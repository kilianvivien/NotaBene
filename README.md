<p align="center">
  <img src="./assets/branding/notabene-icon-master.png" alt="NotaBene app icon" width="128" height="128">
</p>

<h1 align="center">NotaBene</h1>

<p align="center">
  <strong>Your notes. Your Mac. Your intelligence.</strong>
</p>

<p align="center">
  A note-taking app for the Mac, made for students. Take notes in class, keep
  them organized by course, and turn them into revision material, with
  everything stored on your own Mac.
</p>

<p align="center">
  <img alt="Platform: macOS 15+" src="https://img.shields.io/badge/macOS-15%2B-111827?style=flat-square&logo=apple&logoColor=white">
  <img alt="Built with Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white">
  <a href="https://github.com/kilianvivien/NotaBene/releases/tag/v2.0.0"><img alt="Latest release: 2.0.0" src="https://img.shields.io/badge/release-2.0.0-22C55E?style=flat-square"></a>
  <a href="./LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache--2.0-3B82F6?style=flat-square"></a>
</p>

![NotaBene 2.0 in French: the floating sidebar with courses and the library, a law course note on its paper page under a glass formatting toolbar, and the Ask panel explaining the hardest passage of the note](./assets/screenshots/notabene-2.0.0.png)

## What NotaBene is for

NotaBene follows a class from the lecture to the exam:

1. **In the lecture, write fast** — and record the lecture if you like. Each
   paragraph remembers the moment it was typed, so you can replay what the
   lecturer said about it or turn the recording into a linked transcript.
2. **After class, file it.** Courses, sections, tags, `[[wiki links]]` and
   attachments. A PDF or Word handout can become an editable note.
3. **Before the deadline, see what is due.** Tasks with reminders and repeats,
   in and out of Apple Calendar, Moodle or Canvas.
4. **Before the exam, revise from what you wrote.** Instant search,
   flashcards (in the app or Anki), revision sheets, mind maps, podcasts, and
   questions answered from your notes.

The AI tools are optional. Everything else works without an account, a
subscription or a connection.

**Who it is for.** Students first; graduate students and researchers too —
bring a library from Obsidian, Markdown or Notion, write long documents with
footnotes, and annotate PDFs.

**What it is not.** A Mac app only, with no iPhone, iPad or web version, no
cloud sync and no collaboration. Your library is a folder on your Mac.

## Download

**[NotaBene 2.0.0 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v2.0.0/NotaBene_2.0.0_aarch64.dmg)**
— macOS 15 Sequoia or newer, designed for macOS 26 Tahoe. On macOS 13 or 14,
use [NotaBene 1.9.0](https://github.com/kilianvivien/NotaBene/releases/tag/v1.9.0). The 1.9.0 updater cannot tell your macOS version, so
on macOS 13 or 14 it will still offer 2.0.0, which will not open there: skip
that update and keep 1.9.0. On-device transcription needs macOS 26 or newer;
on older versions, transcription is available through Mistral or Albert API
with your own API key. Apple Intelligence as a provider needs macOS 27.

> [!IMPORTANT]
> The DMG is ad-hoc signed and not notarized, so Gatekeeper may block it. Go to
> System Settings → Privacy & Security and choose **Open Anyway**. From 1.4.9,
> NotaBene updates itself; copies of 1.4.8 or earlier need this download once.

A first launch offers a short tour and asks how to begin: import your notes,
explore a sample course, or start empty. Help → NotaBene help (⇧⌘/) covers the
rest.

## Features

| Write                                 | Organize                              | Study                              | Own                              |
| ------------------------------------- | ------------------------------------- | ---------------------------------- | -------------------------------- |
| Rich text with Markdown shortcuts     | Courses, sections, and smart folders  | AI summaries and Q&A with sources  | Everything stored on your Mac    |
| Lecture recording anchored to blocks  | Namespaced tags you can combine       | Audio transcription and flashcards | API keys in the Keychain         |
| LaTeX maths, tables, callouts, code   | Graph, wiki links, and unlinked mentions | Mind maps and diagrams             | Autosave and version history     |
| Re-editable Excalidraw drawings       | Tasks, subtasks, and reminders        | Read aloud and note-to-podcast     | Backups and portable exports     |
| Abbreviations and word completion     | Calendar import and export (`.ics`)   | Define a term in context           | Images stripped of location data |
| PDF, Word, and slides as notes (+OCR) | Bulk select, move, tag, and merge     | Study tools over a whole selection | No account, no telemetry         |
| Attachments and saved web pages       | Import Obsidian, Markdown, and Notion | An agent for multi-step jobs       | Nothing leaves without asking    |

**Editor.** Slash menu, toolbar, find and replace, footnotes and endnotes, a
document map, and word-count targets. Abbreviations expand as you type
(`tvi` → "théorème des valeurs intermédiaires"), and word completion learns
each course's vocabulary — Tab to accept, never inserted on its own.
Settings → Appearance chooses which tools sit in the editor toolbar and which
move to its overflow menu.
Right-click a word or selection for clipboard, formatting, links and vocabulary
commands, or use Correct selection and Rewrite selection to review an AI
proposal for just that passage. Shift-right-click opens the native macOS menu.
Markdown imports and agent-written notes recognize callouts such as
`[!SUMMARY]`, `[!TIP]` and `[!WARNING]`, including titles and collapsible boxes.

**Lecture recording.** ⌥⌘R records into the open note. Every paragraph or
heading started during the recording gets a marker that plays from two
seconds before it. Audio stays on your Mac as an attachment; Settings →
Recording picks the microphone and level. A click on the microphone starts
at once.

**Timetable and lecture notes.** Give a course its sessions, by hand or from a
calendar file. When a lecture is about to start, a line in the sidebar (⇧⌥⌘L)
opens today's note for it. Recording and a notification are each course's choice.

**Slides beside the note.** ⌥⌘Y docks an attached PDF next to the editor, and
⌥⌘[ and ⌥⌘] turn its pages while you type. Each paragraph remembers its slide.

**Lecture review.** After a transcription, compare your notes with what was
said (⇧⌥⌘A): points missed, moments stressed and work announced, each one yours
to play, accept or skip. It only adds to your notes, and uses your AI provider.

**Live dictation.** Choose live dictation from the menu beside the microphone
to write speech directly into the open note with Voxtral 3; click the
microphone again to stop. Dictation inserts text at the caret without saving
an audio attachment.
Connect your Mistral API key in Settings → AI Providers first: microphone audio
is streamed to Mistral while dictation is active. View → Start/stop live
dictation (⇧⌥⌘S) offers the same action from the keyboard.

**Transcription.** Transcribe a lecture recording or another audio attachment
from its player (⇧⌥⌘R). Add the transcript to the note or create a linked note;
each paragraph can play the corresponding audio, and uncertain words are
highlighted for review. On macOS 26+, Apple's speech recognition runs on this
Mac after you install its language assets in Settings → Recording. Mistral
Voxtral 3 and Albert API's Whisper Large v3 are optional hosted choices that
send audio to their API using your key, only when you start a transcription.

**Documents and imports.** File → Convert a document to note (⌘⇧O) turns PDF,
Word, PowerPoint, Excel, OpenDocument, EPUB and more into editable notes,
on-device, with Vision OCR for scans. File → Import notes from another app
(⇧⌥⌘O) brings in an Obsidian vault, a Markdown folder or a Notion export,
with a preview first, links intact, and re-imports that update instead of
duplicating.

**Search.** Titles, bodies, tags and courses, accent-insensitive, with
filters such as `course:Analysis has:drawing after:2026-01-01`, and
`"exact phrases"`, `-exclusions` and `OR`. ⌘K finds
commands beside notes. With on-device sentence embeddings, search, ⌘K and Ask
also find notes that say the same thing in other words, listed after the word
matches.

**Connect your notes.** View → Graph (⌥⇧⌘G) maps your library by course,
with links between notes, named course areas, and larger dots for longer notes.
Pan, zoom, filter by course, tag or last edit, and find a note by name. Click
for its details and connections; double-click or press Return to open it.
Unlinked mentions in the graph and the inspector's Links tab show where one
note names another, with a **Link** button to connect them. With an AI provider,
the graph can suggest links for an unlinked library, show a quick summary,
and open Ask or Synthesise over a note and its links. You review suggested
links before accepting them; the graph and mention detection work offline.
Suggestions follow your current graph filters and remain available after you
have made links. Settings → Graph remembers whether to show mentions or only
connected notes, and lets you adjust how many notes the AI considers, excerpt
length, suggestion count and output allowance. Open it directly from the graph's
Settings button; cancel a request or ask for fresh suggestions at any time.
Turn on **Close in meaning** in the graph's filters to draw lines between notes
that discuss the same ideas without linking each other. This runs on your Mac
with on-device sentence embeddings, not an AI provider. The detail card lists
those notes and lets you link them.

**Visualize.** Turn a note into a focused mind map or a diagram that explains
steps, decisions, dependencies or feedback loops. The preview shows the
learning question and takeaway, with the reasoning behind the structure and
what was left out. Generated mind maps stay shallow and selective; longer
explanations appear below the tree. Both outputs remain editable and export
with the note.

**AI, on your terms.** Anthropic, OpenAI, Mistral, Albert API, Gemini, OpenRouter, Ollama,
LM Studio, Apple Intelligence on-device, or any OpenAI-compatible endpoint —
or none. AI editing tools show proposals for review; the Agent follows your
scope and review settings. Model outputs are validated. Voices can be macOS
system voices, on-device neural voices (Kokoro, Voxtral), or opt-in hosted ones. Hosted speech uses
Gemini 3.8 Flash-Lite TTS or Voxtral 3, with your main Gemini or Mistral API key;
configure each key once in Settings → AI Providers. Local voices are unchanged.

**Agent and MCP.** A local, token-protected
[Model Context Protocol](https://modelcontextprotocol.io/) server lets an
assistant search, read, write, organize and archive notes through the same
checks and history as your own typing, and never delete permanently. The
in-app Agent uses the same 33 tools, including study features and linking
unlinked mentions. Small tasks run after planning; larger tasks, merging and
Trash wait for plan review. Settings → Agent access can require review for
every new task. Follow-ups continue directly with the previous task's context.
Large bulk changes still wait for approval, and each run can be undone as one
step. A budget meter shows progress through the allowance; **Keep going**
continues a task stopped at its limit. An agent's edit to the note you are
typing in merges around your typing. It never overwrites a paragraph you are
changing, and ⌘Z stops at the agent's change. Settings → Agent access sets up
Claude, Codex, Mistral Vibe and other MCP clients.

Settings → Agent access also offers **Automatic**, **Light** and **Thorough**
reasoning for supported models. On Mistral, the Agent uses the Responses API
and defaults to DeepSeek V4.1 Flash, as does the lecture review; other AI
features keep their model choices.

**Exports.** Markdown, HTML, PDF, DOCX and Anki, for a note, a course or a
selection. Manuscript export adds a title page, contents and numbering.
Secrets never appear in an export or backup.

## Privacy

No accounts, cloud sync, telemetry, analytics or ads. Network use covers
configured AI providers, hosted transcription or voice, model downloads,
requested web sources and automatic update checks. Local models and Apple
Intelligence stay on your Mac. Subscribing to a calendar also lets
NotaBene contact that calendar on launch and when you refresh it.

## Status

**NotaBene 2.0.0** brings a new look built for macOS. The sidebar floats over the
window's own material, toolbars are glass capsules, and dialogs open as sheets.
It also adds search by meaning, a redesigned graph that shows notes close in
meaning, and agent edits that merge into the note you are typing in. You can
customise the editor toolbar and record in one click. It needs macOS 15 Sequoia
or newer. It upgrades the library to schema 13, which earlier versions open
read-only, so make a backup before updating. NotaBene updates itself from 1.4.9 on — it checks GitHub after launch
and every few hours, installs while you keep working, and restarts when you
choose, after checking each download against NotaBene's update signature.
Copies of 1.4.8 or earlier need one manual install. Details are in the
[2.0.0 release notes](https://github.com/kilianvivien/NotaBene/releases/tag/v2.0.0).
The app is not signed with a Developer ID or notarized.

See also the [security policy](./SECURITY.md) and
[third-party notices](./THIRD_PARTY_NOTICES.md).

## Build from source

Requires macOS 15+, Node.js 22.22+ (or 24.15+), pnpm, a stable Rust toolchain, Xcode Command
Line Tools, and CMake and Ninja (for the on-device speech runtime).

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
Playwright suite and `pnpm format` applies Prettier.

```mermaid
flowchart LR
    UI["React UI<br/>Editor · AI · MCP bridge"] --> CMD["Shared command layer<br/>validation · history · autosave"]
    CMD --> ADAPTERS["Platform adapters"]
    ADAPTERS --> MEMORY["In-memory store<br/>browser development"]
    ADAPTERS --> TAURI["Tauri IPC"]
    TAURI --> DB["SQLite + FTS5"]
    TAURI --> OS["Keychain · files · audio · TTS"]
    MCP["Authenticated local MCP client"] --> GATEWAY["Rust MCP gateway"]
    GATEWAY --> CMD
```

Four boundaries keep the app predictable:

1. `src/lib/commands/` is the only mutation path.
2. `src/lib/adapters/` isolates browser and Tauri implementations.
3. `src/lib/schema/` validates everything crossing a trust boundary.
4. MCP writes return through the webview and the command layer, so an agent's
   edit gets the same validation and history as a keystroke.

React 19, TypeScript, Vite, Tailwind CSS, Zustand, Zod, TipTap and Excalidraw
in front; Tauri 2 and Rust with `rusqlite`, FTS5, `rmcp` and `axum` behind.
Read [CLAUDE.md](./CLAUDE.md) before changing code.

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

## Playwright browser requirement

Browser tests use the installed stable Google Chrome (`channel: "chrome"`),
version **156.0.8078.73 or later**, instead of Playwright's older bundled Chromium.
Keep Chrome up to date. On a new machine, install stable Google Chrome before
running the tests. Install command: `pnpm exec playwright install chrome`.
