// External client for the disposable year library only. See docs/plan.md §9.2.
// The timestamp travels with the edit, so the webview measures the inbound
// HTTP leg too. Never pass the pairing token on the command line.
import { setTimeout as delay } from 'node:timers/promises';

const noteId = 'year-1';
const original = 'Algèbre linéaire — lecture 1';

async function reply(response, id) {
  if (!response.headers.get('content-type')?.includes('text/event-stream'))
    return response.json();
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop();
    for (const event of events) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      const message = JSON.parse(data);
      if (message.id === id) return message;
    }
  }
  throw new Error('Missing MCP response');
}

export async function connect(token, port, send = fetch) {
  if (!token || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Set NB_MCP_TOKEN and check NB_MCP_PORT');
  const url = 'http://127.0.0.1:' + port + '/mcp';
  const headers = {
    Authorization: 'Bearer ' + token,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
  };
  let sequence = 0;
  async function rpc(method, params, notify = false) {
    const id = notify ? undefined : ++sequence;
    const response = await send(url, {
      method: 'POST',
      headers: { ...headers },
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    if (!response.ok) throw new Error('MCP HTTP ' + response.status);
    if (notify) return;
    const session = response.headers.get('mcp-session-id');
    if (method === 'initialize' && session) headers['Mcp-Session-Id'] = session;
    const message = await reply(response, id);
    if (message.id !== id || message.error || !message.result || message.result.isError)
      throw new Error(
        'MCP rejected ' +
          (params.name ?? method) +
          '. Check write access and fixture revision.',
      );
    return message.result;
  }
  const init = await rpc('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'NotaBene year benchmark', version: '1' },
  });
  headers['MCP-Protocol-Version'] = init.protocolVersion;
  await rpc('notifications/initialized', {}, true);
  return {
    async tool(method, args) {
      const result = await rpc('tools/call', {
        name: 'notabene_' + method,
        arguments: args,
      });
      return JSON.parse(result.content[0].text);
    },
    async close() {
      if (headers['Mcp-Session-Id'])
        await send(url, {
          method: 'DELETE',
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
    },
  };
}

export async function benchmark(tool, route, samples = 100, pause = delay) {
  if (
    !['held', 'native'].includes(route) ||
    !Number.isInteger(samples) ||
    samples < 1 ||
    samples > 200
  )
    throw new Error('Expected held or native and 1–200 samples');
  const note = await tool('read_note', { noteId, format: 'json' });
  const blocks = note.doc?.content;
  if (
    note.id !== noteId ||
    note.title !== original ||
    note.courseId !== 'year-course-1' ||
    note.sectionId !== 'year-course-1-week-0' ||
    !note.updatedAt ||
    blocks?.length !== 50 ||
    !blocks.every(
      (block) =>
        block.type === 'paragraph' &&
        block.content?.length === 1 &&
        block.content[0].text?.trim().split(/\s+/).length === 80,
    )
  )
    throw new Error('Refusing to edit outside the original 4,000-word year fixture');
  let revision = note.updatedAt;
  let changed = false;
  async function rename(title) {
    const saved = await tool('update_note', { noteId, baseUpdatedAt: revision, title });
    if (
      saved.id !== noteId ||
      saved.title !== title ||
      !saved.updatedAt ||
      saved.updatedAt === revision
    )
      throw new Error('Missing write receipt. Check the disposable fixture.');
    revision = saved.updatedAt;
    changed = title !== original;
  }
  try {
    for (let i = -5; i < samples; i++) {
      const state = await tool('get_app_state', {});
      if (!state.windowOpen || (state.openNoteId === noteId) !== (route === 'held'))
        throw new Error(
          'Keep the fixture window visible and check the requested editor lease',
        );
      const sent = (performance.timeOrigin + performance.now()).toFixed(3);
      await rename(`NB-year ${route} ${i < 0 ? 'warmup' : i} ${sent}`);
      await pause(200);
    }
  } finally {
    // Restore only against our last acknowledged revision. Never retry a
    // lost response against a freshly read revision.
    if (changed) await rename(original);
  }
}

if (import.meta.main) {
  const client = await connect(
    process.env.NB_MCP_TOKEN,
    Number(process.env.NB_MCP_PORT ?? 22600),
  );
  try {
    const samples = Number(process.argv[3] ?? 100);
    await benchmark(client.tool, process.argv[2], samples);
    console.log(
      `Sent ${samples} measured edits. Verify the same sample count with scripts/year-report.js in Web Inspector.`,
    );
  } finally {
    await client.close();
  }
}
