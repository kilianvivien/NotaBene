<p align="center">
  <img src="./assets/branding/notabene-icon-master.png" alt="NotaBene app icon" width="128" height="128">
</p>

<h1 align="center">NotaBene</h1>

<p align="center">
  <strong>Your notes. Your Mac. Your intelligence.</strong>
</p>

<p align="center">
  A note-taking app for the Mac, made for students. Take notes in class, keep
  them organized by course, and turn them into revision material — with
  everything stored on your own Mac.
</p>

<p align="center">
  <img alt="Platform: macOS 15+" src="https://img.shields.io/badge/macOS-15%2B-111827?style=flat-square&logo=apple&logoColor=white">
  <img alt="Built with Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white">
  <a href="https://github.com/kilianvivien/NotaBene/releases/tag/v2.1.1"><img alt="Latest release: 2.1.1" src="https://img.shields.io/badge/release-2.1.1-22C55E?style=flat-square"></a>
  <a href="./LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache--2.0-3B82F6?style=flat-square"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.fr.md">Français</a>
</p>

<p align="center">
  <a href="#download"><strong>Download</strong></a> ·
  <a href="https://notabene-demo.vercel.app"><strong>Try the demo</strong></a> ·
  <a href="#whats-new-in-21">What's new</a> ·
  <a href="#features">Features</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#build-from-source">Build from source</a>
</p>

![NotaBene 2.0 in French: the floating sidebar with courses and the library, a law course note on its paper page under a glass formatting toolbar, and the Ask panel explaining the hardest passage of the note](./assets/screenshots/notabene-2.0.0.png)

## At a glance

NotaBene follows a class from the lecture to the exam.

| When                    | What NotaBene does                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **During the lecture**  | Write fast and, if you like, record. Each paragraph remembers when it was typed, so you can replay what was said about it.          |
| **After class**         | File notes by course, section and tag. Link them with `[[wiki links]]`. Turn a PDF or Word handout into an editable note.           |
| **Before the deadline** | See what is due: tasks with reminders and repeats, to and from Apple Calendar, Moodle or Canvas.                                    |
| **Before the exam**     | Revise from what you wrote: instant search, flashcards (in the app or Anki), mind maps, revision sheets, podcasts and AI questions. |

- **AI is optional.** Everything else works with no account, no subscription
  and no connection.
- **Your library is a folder on your Mac.** No cloud, no tracking, nothing
  sent anywhere unless you ask.
- **Who it is for:** students first, and graduate students and researchers
  too — bring a library from Obsidian, Markdown or Notion, write long
  documents with footnotes, and annotate PDFs.
- **What it is not:** there is no iPhone, iPad or web version, no sync and no
  collaboration. The [web demo](https://notabene-demo.vercel.app) is only for trying
  the app.

## Download

### **[⬇ NotaBene 2.1.1 for Apple silicon (.dmg)](https://github.com/kilianvivien/NotaBene/releases/download/v2.1.1/NotaBene_2.1.1_aarch64.dmg)**

Needs **macOS 15 Sequoia or newer**; designed for macOS 26 Tahoe.

**Just want a look?** [Try the demo in your browser](https://notabene-demo.vercel.app),
with a sample library to explore. Nothing you write there is saved, and AI
and recording are only in the Mac app. It needs a computer-sized window.

> [!IMPORTANT]
> **First launch.** The app is not notarized by Apple, so macOS may block it
> the first time. Open System Settings → Privacy & Security and choose
> **Open Anyway**.

> [!WARNING]
> **Still on macOS 13 or 14?** Keep
> [NotaBene 1.9.0](https://github.com/kilianvivien/NotaBene/releases/tag/v1.9.0).
> Its updater cannot tell which macOS you run, so it will still offer 2.0.0,
> which does not open there. Skip that update.

**Updates.** NotaBene updates itself (from 1.4.9 on). It checks after launch
and every few hours, installs while you work, and restarts when you choose.
Each download is checked against NotaBene's signature. **Make a backup
(⌘⇧B) before updating to 2.0:** it upgrades the library to a format earlier
versions can only read.

**First steps.** The first launch offers a short tour, then asks how to
begin: import your notes, explore a sample course, or start empty.
Help → NotaBene help (⇧⌘/) covers the rest.

## What's new in 2.1

- **Your own agent (experimental).** Use Mistral Vibe or Codex in the AI
  panel, on your own account and without an API key. It asks before each
  change, and a whole turn can be undone in one step.
- **Opens on your last note**, with lighter autosaves.
- **Better search.** Choose the model that reads your notes for search by
  meaning, find notes with most of your words, and get a suggestion when a
  word is misspelled.
- **Ask shows its passages.** Click a reference to open the note at the
  passage it names.
- **After the lecture,** hosted transcription sends several parts at once and
  takes names from your slides, and the review shows findings as they arrive.
- **It remembers what you refused:** suggestions you turn down stop coming
  back.

Everything else is in the [2.1.0 release notes](https://github.com/kilianvivien/NotaBene/releases/tag/v2.1.0).
The new look, the redesigned graph and search by meaning came with
[2.0.0](https://github.com/kilianvivien/NotaBene/releases/tag/v2.0.0).

## Features

### Write

- **A rich editor** with Markdown shortcuts, a `/` slash menu, tables,
  callouts, code, LaTeX maths, footnotes and endnotes, find and replace, a
  document map, and word-count targets.
- **Re-editable drawings** (Excalidraw), attachments, and saved web pages.
- **Write faster.** Abbreviations expand as you type
  (`tvi` → "théorème des valeurs intermédiaires"). Word completion learns
  each course's vocabulary: press Tab to accept, it never inserts on its own.
- **Right-click** a word or selection for formatting, links, vocabulary, and
  _Correct_ or _Rewrite selection_ with AI (you review the proposal first).
- **Choose your toolbar** in Settings → Appearance: which tools stay in the
  bar and which go in its overflow menu.

### In the lecture

| Feature                 | How it works                                                                                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Recording** ⌥⌘R       | Click the microphone to start at once. Every paragraph typed while recording gets a marker that plays from two seconds before it. The audio stays on your Mac.              |
| **Timetable**           | Give a course its sessions, by hand or from a calendar file. When a lecture is about to start, a line in the sidebar (⇧⌥⌘L) opens today's note for it.                      |
| **Slides beside you**   | ⌥⌘Y docks an attached PDF next to the editor; ⌥⌘[ and ⌥⌘] turn the pages while you type. Each paragraph remembers its slide, and the slides follow the recording on replay. |
| **Transcription** ⇧⌥⌘R  | Turn a recording into text, in the note or as a linked note. Each paragraph plays its audio, and uncertain words are highlighted for review.                                |
| **Lecture review** ⇧⌥⌘A | Compare your notes with what was said: points you missed, moments the lecturer stressed, and work announced. You accept or skip each one; it only ever adds to your notes.  |
| **Live dictation** ⇧⌥⌘S | Speak and the words appear at the caret, through Mistral's Voxtral 3.1 with your own key. Start it from the menu beside the microphone. No audio is kept.                     |

Transcription runs on your Mac with Apple's speech recognition (macOS 26 or
newer). Mistral Voxtral 3.1 and Albert API are optional hosted engines, used
with your key and only when you start a transcription.

### Organize and find

- **Courses, sections, tags and smart folders.** Tags can be combined,
  notes moved, tagged or merged in bulk.
- **Search** titles, text, tags and courses, ignoring accents, with filters
  such as `course:Analysis has:drawing after:2026-01-01`, `"exact phrases"`,
  `-exclusions` and `OR`. It also finds text inside attached PDFs and slides.
- **Search by meaning** adds notes that say the same thing in other words,
  after the word matches. Settings → General chooses what reads your notes:
  Apple’s model (the default), multilingual-e5-small (a 135 MB download that
  runs on your Mac) or Mistral Embed (your notes are sent to Mistral, with your
  key). ⌘K searches notes and commands together.
- **Related notes** in the inspector's Links tab, each with the reason it was
  suggested, plus places where another note names this one without a link.
- **Tasks** with subtasks, due dates, reminders and repeats. Import and export
  `.ics`, or subscribe to a school calendar by its link.
- **Imports.** Bring in an Obsidian vault, a Markdown folder or a Notion
  export (⇧⌥⌘O), with a preview first and links kept. Convert PDF, Word,
  PowerPoint, Excel, EPUB and more into editable notes (⌘⇧O), with OCR for
  scans.

### See how your notes connect

The **graph** (View → Graph, ⌥⇧⌘G) maps your library by course.

- Each course is a tinted area; bigger dots are longer notes.
- Lines show links, and dotted lines show where one note mentions another.
- **Close in meaning** (in Filters) draws curves between notes that discuss
  the same ideas without being linked.
- Click a note for its details and connections; double-click to open it.
- Pan, zoom, filter by course, tag or date, and find a note by name.
- With an AI provider: _Suggest links_, a quick summary, and Ask or Synthesise
  over a note and its links. You approve every link before it is written.

### Revise

- **Ask** questions about a note, a course or the whole library. Answers cite
  their sources, including the moment in a lecture where something was said.
- **Flashcards**, reviewed in the app or exported to Anki.
- **Mind maps and diagrams** that explain steps, decisions and dependencies.
  Both stay editable and export with the note.
- **Revision sheets** that combine several notes, and **Define** for a term in
  context.
- **Listen** to a note read aloud or as a podcast, with macOS voices,
  on-device neural voices, or hosted ones.

### AI on your terms

| You choose              | Options                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **A provider, or none** | Anthropic, OpenAI, Mistral, Albert API, Gemini, OpenRouter, Ollama, LM Studio, Apple Intelligence, or any OpenAI-compatible endpoint |
| **A model**             | Picked from each provider's list in Settings → AI Providers. Keys are stored in the macOS Keychain.                                  |
| **Local only**          | Ollama, LM Studio and Apple Intelligence (macOS 27) run on your Mac.                                                                 |
| **What gets written**   | Edits from AI are proposals you review. Everything a model returns is checked before it reaches a note.                              |

**The Agent** handles multi-step jobs — "tag every note from this week's
lectures", "link these notes together", "make flashcards for chapter 3". It
plans first, waits for your review on large or destructive plans, and each
run can be undone in one step. It can never delete anything permanently.

**MCP.** A local, token-protected
[Model Context Protocol](https://modelcontextprotocol.io/) server lets Claude
Code and the Claude app search, read and edit your notes with the same 33 tools
and the same safety rules. Connect both with one switch in Settings → Agent
access.

### Keep it safe

- Autosave, version history, and backups (⌘⇧B) you can restore.
- Export to Markdown, HTML, PDF, Word and Anki, for one note, a course or a
  selection. Manuscript export adds a title page, contents and numbering.
- API keys never appear in an export or a backup. Location data is stripped
  from images.

## Privacy

No accounts, cloud sync, telemetry, analytics or ads. NotaBene only goes
online for:

- the AI providers you configure, and hosted transcription or voices if you
  choose them;
- Mistral Embed, if you choose it for search by meaning: it is sent your notes
  as you change them, and your searches;
- model downloads you start, and web pages or web search you ask for;
- calendars you subscribe to (on launch and when you refresh);
- your own agent (Mistral Vibe, Codex or Antigravity), if you choose it: it runs under your account
  and sends what it reads to its maker;
- update checks.

Local models and Apple Intelligence stay on your Mac. Conversations with your
own agent are kept on your Mac and never in a backup. You can delete them in
Settings. The agent may keep its own copy.

## Requirements

| Feature                              | Needs                                                |
| ------------------------------------ | ---------------------------------------------------- |
| NotaBene 2.1                         | macOS 15 Sequoia or newer, Apple silicon             |
| On-device transcription              | macOS 26 Tahoe or newer (or a hosted engine and key) |
| Apple Intelligence as an AI provider | macOS 27                                             |
| Search by meaning, Close in meaning  | Apple’s model for your language, or one you choose   |

The app is ad-hoc signed and not notarized. See the
[security policy](./SECURITY.md) and
[third-party notices](./THIRD_PARTY_NOTICES.md).

---

## Build from source

Requires macOS 15+, Node.js 22.22+ (or 24.15+), pnpm, a stable Rust toolchain,
Xcode Command Line Tools, and CMake and Ninja (for the on-device speech
runtime).

```bash
xcode-select --install
brew install cmake ninja
corepack enable
pnpm install
```

| Command            | What it does                                                   |
| ------------------ | -------------------------------------------------------------- |
| `pnpm dev`         | Web UI on `localhost:5173` with an in-memory store (no saving) |
| `pnpm tauri:dev`   | The full desktop app with SQLite                               |
| `pnpm tauri:build` | `.app` and `.dmg` under `src-tauri/target/release/bundle/`     |

The first Tauri run builds the pinned CrispASR/GGML runtime
(`scripts/prepare-crispasr-macos.sh`); later runs reuse it.

## Development

Before a pull request, run `pnpm typecheck && pnpm lint && pnpm test`, plus
`cargo check` in `src-tauri/` when Rust changed. `pnpm e2e` runs the
Playwright suite.

```mermaid
flowchart LR
    UI["React UI<br/>Editor · AI · Agent"] --> CMD["Command layer<br/>validation · editor coordination"]
    CMD --> ADAPTERS["Platform adapters"]
    ADAPTERS --> MEMORY["In-memory store + WASM core<br/>browser development"]
    ADAPTERS --> TAURI["Tauri IPC"]
    TAURI --> CORE["Rust core<br/>write plans · search · documents"]
    CORE --> DB["SQLite + FTS5"]
    TAURI --> OS["Keychain · files · audio · speech"]
    MCP["Authenticated local MCP client"] --> GATEWAY["Rust MCP server"]
    GATEWAY --> CORE
    GATEWAY -. edits to the open note .-> CMD
```

Four boundaries keep the app predictable:

1. **Rust owns library writes.** Each change is planned in `src-tauri/core`
   and committed in one transaction in `src-tauri/store`; the browser build
   runs the same plans through WASM.
2. **`src/lib/adapters/`** is the only place that knows about Tauri.
3. **`src/lib/schema/`** validates everything that crosses a trust boundary:
   backups, MCP payloads, model output.
4. **MCP and the in-app Agent** call the same commands as the interface, and
   an edit to the note open in the editor goes through the editor, so it gets
   the same checks, history and undo as typing.

React 19, TypeScript, Vite, Tailwind CSS, Zustand, Zod, TipTap and Excalidraw
in front; Tauri 2 and Rust with `rusqlite`, FTS5, `rmcp` and `axum` behind.
Read [CLAUDE.md](./CLAUDE.md) before changing code.

Browser tests use the installed stable Google Chrome
(`channel: "chrome"`), version **156.0.8078.73 or later**, rather than
Playwright's bundled Chromium. On a new machine, run
`pnpm exec playwright install chrome` first.

## Contributing

Issues, focused pull requests and product feedback are welcome. Open an issue
before a large change, keep user-facing text in both English and French, add
tests for changed behaviour, and never include real notes, keys or personal
data in reports or fixtures.

## Acknowledgements

NotaBene stands on a lot of other people's work. Copyright stays with each
project's contributors; this list is attribution, not a substitute for the
licences, which ship in full inside the installed packages.

| Project                                                                                                                     | Licence                                            | What it does here                       |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------- |
| [Tauri](https://tauri.app/)                                                                                                 | Apache-2.0 OR MIT                                  | Native macOS shell and plugins          |
| [rusqlite](https://github.com/rusqlite/rusqlite) / [SQLite](https://sqlite.org/)                                            | MIT / public domain                                | The local library and FTS5 search       |
| [rmcp](https://github.com/modelcontextprotocol/rust-sdk) / [axum](https://github.com/tokio-rs/axum)                         | Apache-2.0 / MIT                                   | The authenticated local MCP server      |
| [Tokio](https://tokio.rs/) / [reqwest](https://github.com/seanmonstar/reqwest) / [rustls](https://github.com/rustls/rustls) | MIT / Apache-2.0 OR MIT / Apache-2.0 OR ISC OR MIT | Async runtime and AI provider transport |
| [React](https://react.dev/)                                                                                                 | MIT                                                | Interface runtime                       |
| [TipTap](https://tiptap.dev/) / [ProseMirror](https://prosemirror.net/)                                                     | MIT                                                | The authoring surface                   |
| [Excalidraw](https://excalidraw.com/)                                                                                       | MIT                                                | Re-editable drawings                    |
| [KaTeX](https://katex.org/)                                                                                                 | MIT                                                | LaTeX maths rendering                   |
| [Tailwind CSS](https://tailwindcss.com/)                                                                                    | MIT                                                | Styling toolchain                       |
| [Lucide](https://lucide.dev/)                                                                                               | ISC                                                | Interface icons                         |
| [Zustand](https://github.com/pmndrs/zustand) / [Immer](https://immerjs.github.io/immer/)                                    | MIT                                                | Application state                       |
| [Zod](https://zod.dev/)                                                                                                     | MIT                                                | Runtime schema validation               |
| [i18next](https://www.i18next.com/)                                                                                         | MIT                                                | English and French localization         |
| [AnyDoc](https://crates.io/crates/anydoc)                                                                                   | MIT                                                | Local document import                   |
| [PDF.js](https://mozilla.github.io/pdf.js/)                                                                                 | Apache-2.0                                         | In-app PDF preview                      |
| [docx-preview](https://github.com/VolodymyrBaydalka/docxjs)                                                                 | Apache-2.0                                         | In-app DOCX preview                     |
| [docx](https://docx.js.org/) / [pdfmake](https://pdfmake.github.io/docs/)                                                   | MIT                                                | Word and PDF export                     |
| [fflate](https://github.com/101arrowz/fflate)                                                                               | MIT                                                | Backups and portable archives           |
| [CrispASR](https://github.com/CrispStrobe/CrispASR) / [GGML](https://github.com/ggml-org/ggml)                              | MIT                                                | On-device neural speech runtime         |
| [wasm-media-encoders](https://github.com/arseneyr/wasm-media-encoders)                                                      | MIT                                                | Local MP3 podcast encoding              |
| [Lora](https://fonts.google.com/specimen/Lora)                                                                              | SIL OFL 1.1                                        | The bundled typeface                    |

Speech models are not bundled. If you install one, it is downloaded from a
pinned Hugging Face revision under its own terms: **Kokoro 82M** (Apache-2.0;
voice packs and dictionaries MIT) and **Voxtral 4B** (CC BY-NC 4.0,
non-commercial only). [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) holds
the complete notices.

## License

NotaBene is available under the [Apache License 2.0](./LICENSE).
