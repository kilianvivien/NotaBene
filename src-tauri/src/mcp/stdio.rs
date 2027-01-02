//! NotaBene as the program the Claude app starts: it reads MCP messages on
//! standard input, passes them to the server of the NotaBene that is open, and
//! writes the answers. It opens no library and no window.
//!
//! The Claude app starts it once and keeps it, while NotaBene may be closed
//! and opened again. The server then no longer knows the session, so a new one
//! is opened the way the first was, unseen by the Claude app.
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::{header, Response, StatusCode};
use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::Mutex;

pub const FLAG: &str = "--mcp-stdio";
pub const TOKEN: &str = "NOTABENE_MCP_TOKEN";
const SESSION: &str = "mcp-session-id";

const CLOSED: &str = "NotaBene is not open, or its access for Claude is turned off. Ask the user to open NotaBene and check Settings, Agent access.";
const CHANGED: &str =
    "NotaBene no longer accepts this connection. Ask the user to quit and reopen the Claude app.";
const BROKEN: &str = "NotaBene stopped before it answered. If this was a change, check whether it was made before trying again.";

/// The whole program, when NotaBene is started with `FLAG` and a port.
pub fn main(port: Option<String>) -> i32 {
    let port = port.and_then(|port| port.parse::<u16>().ok());
    let (Some(port), Ok(token)) = (port, std::env::var(TOKEN)) else {
        eprintln!("usage: {TOKEN}=… notabene {FLAG} <port>");
        return 2;
    };
    crate::tls::ensure_provider();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime can be built");
    let input = tokio::io::BufReader::new(tokio::io::stdin());
    runtime.block_on(pass_on(port, token, input, tokio::io::stdout()));
    // Standard input is read on a thread that cannot be stopped.
    runtime.shutdown_background();
    0
}

struct Way<W> {
    http: reqwest::Client,
    url: String,
    token: String,
    session: Mutex<Session>,
    output: Mutex<W>,
}

#[derive(Default)]
struct Session {
    id: Option<String>,
    /// How the Claude app opened it, to open another the same way.
    hello: Option<String>,
}

async fn pass_on<W: AsyncWrite + Send + Unpin + 'static>(
    port: u16,
    token: String,
    input: impl AsyncBufRead + Unpin,
    output: W,
) {
    let http = reqwest::Client::builder()
        // The library is on this Mac, never behind the proxy.
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .expect("a client can be built");
    let way = Arc::new(Way {
        http,
        url: format!("http://127.0.0.1:{port}/mcp"),
        token,
        session: Mutex::default(),
        output: Mutex::new(output),
    });
    let mut asked = tokio::task::JoinSet::new();
    let mut lines = input.lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let method = message["method"].as_str().unwrap_or_default();
        if method == "initialize" {
            *way.session.lock().await = Session {
                id: None,
                hello: Some(line.clone()),
            };
        }
        // Requests may overlap. What has to come first is waited for.
        if message.get("id").is_none() || method == "initialize" {
            way.carry(line, message).await;
        } else {
            let way = way.clone();
            asked.spawn(async move { way.carry(line, message).await });
        }
        while asked.try_join_next().is_some() {}
    }
    while asked.join_next().await.is_some() {}
}

impl<W: AsyncWrite + Unpin> Way<W> {
    async fn carry(&self, line: String, message: Value) {
        let Err(why) = self.ask(&line).await else {
            return;
        };
        // Only a request is owed an answer.
        if let (Some(id), true) = (message.get("id"), message.get("method").is_some()) {
            let error = json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":why}});
            self.say(&error.to_string()).await;
        }
    }

    async fn ask(&self, line: &str) -> Result<(), &'static str> {
        let id = self.session.lock().await.id.clone();
        let mut response = self.post(line, id.as_deref()).await?;
        // Never carried out: the server did not know who was asking.
        if response.status() == StatusCode::NOT_FOUND && id.is_some() {
            let id = self.open_again(id).await?;
            response = self.post(line, id.as_deref()).await?;
        }
        if response.status() == StatusCode::UNAUTHORIZED {
            return Err(CHANGED);
        }
        if !response.status().is_success() {
            return Err(BROKEN);
        }
        if let Some(id) = session_of(&response) {
            self.session.lock().await.id = Some(id);
        }
        self.hear(response, true).await
    }

    async fn post(&self, line: &str, session: Option<&str>) -> Result<Response, &'static str> {
        let mut request = self
            .http
            .post(&self.url)
            .bearer_auth(&self.token)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .body(line.to_owned());
        if let Some(session) = session {
            request = request.header(SESSION, session);
        }
        request
            .send()
            .await
            .map_err(|error| if error.is_connect() { CLOSED } else { BROKEN })
    }

    /// A new session in place of `lost`, unless another request opened it.
    async fn open_again(&self, lost: Option<String>) -> Result<Option<String>, &'static str> {
        let mut session = self.session.lock().await;
        if session.id != lost {
            return Ok(session.id.clone());
        }
        let hello = session.hello.clone().ok_or(BROKEN)?;
        let response = self.post(&hello, None).await?;
        let id = session_of(&response).ok_or(BROKEN)?;
        self.hear(response, false).await?;
        let ready = json!({"jsonrpc":"2.0","method":"notifications/initialized"});
        self.post(&ready.to_string(), Some(&id)).await?;
        session.id = Some(id);
        Ok(session.id.clone())
    }

    /// An answer comes as one message, or as a stream of them.
    async fn hear(&self, response: Response, pass: bool) -> Result<(), &'static str> {
        let kind = response.headers().get(header::CONTENT_TYPE);
        let streamed = kind.is_some_and(|kind| kind.as_bytes().starts_with(b"text/event-stream"));
        if !streamed {
            let body = response.text().await.map_err(|_| BROKEN)?;
            if pass && !body.trim().is_empty() {
                self.say(body.trim()).await;
            }
            return Ok(());
        }
        let mut answered = false;
        let mut waiting = Vec::new();
        let mut chunks = response.bytes_stream();
        while let Some(chunk) = chunks.next().await {
            waiting.extend_from_slice(&chunk.map_err(|_| BROKEN)?);
            while let Some(end) = waiting.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = waiting.drain(..=end).collect();
                let line = String::from_utf8_lossy(&line);
                // The server writes each message on one line.
                let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                    continue;
                };
                if data.is_empty() {
                    continue;
                }
                answered |= serde_json::from_str::<Value>(data)
                    .is_ok_and(|message| message.get("method").is_none());
                if pass {
                    self.say(data).await;
                }
            }
        }
        if answered {
            Ok(())
        } else {
            Err(BROKEN)
        }
    }

    async fn say(&self, message: &str) {
        let mut output = self.output.lock().await;
        // Nobody reads any more: standard input ends next.
        let _ = output.write_all(format!("{message}\n").as_bytes()).await;
        let _ = output.flush().await;
    }
}

fn session_of(response: &Response) -> Option<String> {
    let id = response.headers().get(SESSION)?;
    id.to_str().ok().map(String::from)
}

#[cfg(test)]
mod tests {
    use super::super::bridge::McpBridge;
    use super::super::native::Reader;
    use super::super::server::{serve, ServerHandle};
    use super::super::tools::NotaBeneMcpServer;
    use super::*;
    use tokio::io::{BufReader, DuplexStream, Lines, ReadHalf, WriteHalf};

    async fn nota_bene(port: u16, token: &str, store: &crate::db::Store) -> ServerHandle {
        let listener = loop {
            // The one before may still be letting go of the port.
            if let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
                break listener;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        let reader = Reader {
            store: store.clone(),
            documents: None,
            similarity: false,
        };
        let tools = move || {
            let bridge = Arc::new(McpBridge::detached());
            NotaBeneMcpServer::new(bridge, reader.clone(), true)
        };
        serve(listener, token.into(), None, tools, |_| ()).unwrap()
    }

    struct Claude {
        input: WriteHalf<DuplexStream>,
        output: Lines<BufReader<ReadHalf<DuplexStream>>>,
    }

    impl Claude {
        fn start(port: u16, token: &str) -> Self {
            let (ours, theirs) = tokio::io::duplex(1 << 20);
            let (read, write) = tokio::io::split(theirs);
            tokio::spawn(pass_on(port, token.into(), BufReader::new(read), write));
            let (output, input) = tokio::io::split(ours);
            Self {
                input,
                output: BufReader::new(output).lines(),
            }
        }

        async fn tell(&mut self, message: Value) {
            let line = format!("{message}\n");
            self.input.write_all(line.as_bytes()).await.unwrap();
        }

        async fn ask(&mut self, id: u32, method: &str, params: Value) -> Value {
            self.tell(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
                .await;
            let line = tokio::time::timeout(Duration::from_secs(10), self.output.next_line());
            let line = line.await.expect("an answer").unwrap().unwrap();
            let answer: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(answer["id"], id, "{answer}");
            answer
        }

        async fn hello(&mut self) -> Value {
            let hello = json!({"protocolVersion":"2025-06-18","capabilities":{},
                "clientInfo":{"name":"claude-ai","version":"1"}});
            let answer = self.ask(1, "initialize", hello).await;
            self.tell(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
                .await;
            answer
        }

        async fn courses(&mut self, id: u32) -> Value {
            let call = json!({"name":"notabene_list_courses","arguments":{}});
            self.ask(id, "tools/call", call).await
        }
    }

    #[tokio::test]
    async fn the_claude_app_reaches_the_library_and_survives_a_relaunch() {
        crate::tls::ensure_provider();
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("library.sqlite");
        let store = crate::db::Store::open(&path, Default::default()).unwrap();
        let first = nota_bene(0, "a-pairing-token", &store).await;
        let port = first.port;

        let mut claude = Claude::start(port, "a-pairing-token");
        let hello = claude.hello().await;
        assert!(hello["result"]["serverInfo"].is_object(), "{hello}");
        let tools = claude.ask(2, "tools/list", json!({})).await;
        assert!(tools["result"]["tools"].as_array().unwrap().len() > 30);
        assert!(claude.courses(3).await["result"].is_object());

        first.shutdown();
        let second = nota_bene(port, "a-pairing-token", &store).await;
        let answer = claude.courses(4).await;
        assert!(answer["result"].is_object(), "{answer}");

        second.shutdown();
        let _other = nota_bene(port, "another-token", &store).await;
        assert_eq!(claude.courses(5).await["error"]["message"], CHANGED);
    }

    #[tokio::test]
    async fn a_closed_nota_bene_is_said_in_words() {
        crate::tls::ensure_provider();
        let free = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = free.local_addr().unwrap().port();
        drop(free);
        let mut claude = Claude::start(port, "a-pairing-token");
        assert_eq!(claude.hello().await["error"]["message"], CLOSED);
    }
}
