# CLAUDE.md

Concise guidance for working in NotaBene.

## Product

NotaBene is a local-first, privacy-first note-taking app for students: rich
class notes, course organization, fast search, clean exports, and
bring-your-own-key AI. macOS desktop (Tauri), with a web-ready core.

Everything stays on the user's machine. No accounts, no cloud, no telemetry.

**Scope test, decided 2026-08-09: students first, researchers second.** The
undergraduate in a lecture is still the primary user and keeps a veto — nothing
for the researcher may make the class-notes path slower or harder to learn —
but "a grad student would use this and an undergraduate would not" is no longer
a reason to reject a feature. macOS only: no mobile, no web as a product. See
`docs/plan.md` §1, which also lists what that direction explicitly rules out.

Source of truth (these live in `docs/`, which is gitignored — they are working
documents, not shipped artifacts):

- `docs/PRD-notabene-v0.1.md` — product spec. Written for the student-only
  scope; §1 of the plan is what supersedes it on direction.
- `docs/plan.md` — the current plan: what is done, what is open, and what is
  settled. Keep it current; edit an item rather than starting a new document.
- `docs/GeoCarto-design.md` — the Liquid Glass design system.
- `docs/archive/` — superseded planning documents, with a README explaining what
  each one was and which parts of it survived into `plan.md`. The phased
  implementation plan lives there now; phases A–I are all complete.

## Commands

```bash
pnpm dev         # Vite dev server, port 5173 (in-memory store)
pnpm tauri:dev   # full desktop app with SQLite
pnpm build       # typecheck + production build
pnpm typecheck   # TypeScript only
pnpm test        # Vitest
pnpm lint        # ESLint
pnpm format      # Prettier write
pnpm core:build  # rebuild notabene-core's WASM after a change in src-tauri/core
```

Run `pnpm typecheck && pnpm lint && pnpm test` before committing, plus
`cargo check` in `src-tauri/` when Rust changed (`cargo test --workspace`
there also runs the document helper's crash tests).

## Stack

React 19, TypeScript (strict), Vite, Tailwind v4, Zustand + immer, Zod,
TipTap/ProseMirror, Excalidraw, react-i18next, lucide-react. Tauri 2 shell with
rusqlite + FTS5, and an embedded rmcp/axum MCP server. Package manager: pnpm.

## Architecture

Four rules carry most of the weight:

1. **Rust commands own library mutations.** Put write decisions in
   `src-tauri/core/src/command.rs` or the matching domain module. Keep
   SQLite reads, revision checks and writes together in a transaction in
   `src-tauri/store/src/db/`. The memory adapter runs the same plans via
   WASM. Use `src/lib/commands/` for input validation, user choices, editor
   coordination and refreshing views. Components and MCP handlers call
   those wrappers. Keep raw row upserts out of the public adapter and IPC.
   Tests can seed the memory adapter directly.
2. **`src/lib/adapters/` is the platform boundary.** No file outside it may
   import `@tauri-apps/*`. `adapters/index.ts` picks implementations by runtime;
   a future web build changes that one file.
3. **`src/lib/schema/` is the contract.** Anything crossing a trust boundary — a
   backup, an MCP payload, an LLM's JSON — is parsed through it first. Its Rust
   counterparts are `src-tauri/store/src/db/model.rs` and `db/schema.sql`; **all three
   move together**, in the same commit, with a `SCHEMA_VERSION` bump.
4. **MCP edits to the held note go through the editor.** This keeps editor coordination, autosave and version history
   shared with the UI. The authenticated server answers every read but
   `get_app_state` directly from the store (`src-tauri/src/mcp/native/`);
   `get_app_state` asks the webview, or answers `windowOpen: false` itself
   while the window is hidden. The task tools, the six that file, tag,
   archive, trash, restore notes or create a course, `create_note`,
   `merge_notes`, `link_mentions` and
   `update_note` also commit natively (`native/writes.rs`), calling the
   plans the app's commands call — except an edit to the title or text of
   the note the editor holds: the editor's lease (`mcp_editor_lease`,
   taken before `openNote` reads) routes that to the window, under the
   lock a native commit holds. A held source routes a whole merge or link
   batch to the window. Reads of that note ask it to save
   first (`flush_editor`). There `applyAgentEdit` (`editorStore.ts`)
   moves the edit onto the student's latest blocks
   (`src/lib/notes/coedit.ts`), refuses one that touches a block they
   changed, and the editor takes only the changed blocks
   (`src/editor/externalDoc.ts`). The student's ⌘Z stops at an agent's
   change (`UndoOutcome::AgentChange`) rather than undoing it. The
   open note adopts what they change through `reconcileOpenNote` in
   `editorStore.ts`, and an autosave refused only because metadata moved
   saves again. Native tools refuse and parse arguments as the handler's
   Zod schema does (`tool-arguments.json` holds both). Native calls send a
   completion notice for the activity log. `read_note` renders each
   top-level block separately so patch indexes include empty paragraphs.
   The search box and MCP share the Rust query parser in `core/src/search.rs`
   through WASM and native builds.
   Five study tools validate and coordinate in `native/study.rs`. The
   provider and block renderers run via `study_propose`. Recheck the target
   revision before writing and send only the edit to `study_apply` for a
   held target. Log the outer tool once. Lecture review stays proposal-only.
   `native/exports.rs` confines exports to the Downloads grant. PDF and
   HTML containing math still require the webview renderer.

SQLite lives in the native-only `notabene-store` crate (`src-tauri/store`).
Keep all SQL and transactions there. The app's `src-tauri/src/db/` owns
Tauri paths, the cross-machine lock, the desktop version on exports and
the large benchmark fixtures. Run `cargo test -p notabene-store` from
`src-tauri/` for the database suite without compiling the desktop app.
The platform-independent `notabene-core` still builds for WASM.

## Conventions

- Build UI from `src/components/glass/` and the tokens in
  `src/styles/tokens.css`. Support light and dark themes plus the selectable
  accent palette. Token prefix is `--nb-`.
- **2.0 aims for the most native macOS look (owner, 2026-12-14)**, targeting
  Tahoe 26 and Sequoia 15 (`docs/plan.md` §9.1). Follow Tahoe's conventions
  over house habit: a floating inset glass sidebar over the window's real
  material, glass toolbar capsules, floating sheets, native menus where they
  can keep behaviour. Transparency must be real (window vibrancy or
  `backdrop-filter`), never imitated with coloured gradients, and text on it
  must stay readable. The note itself stays on an opaque paper surface.
- Every translucent surface turns opaque under `html[data-reduce-transparency='true']`,
  which comes from macOS (`accessibility.rs`); WebKit has no
  `prefers-reduced-transparency`, so never rely on the media query alone.
- The window itself fills the screen edge to edge — the OS draws the frame.
  Panels inside it may float and round their corners as Tahoe's do; the
  whole shell must not become an inset "window" panel.
- Split state in `src/lib/state/`: `uiStore` (chrome), `libraryStore` (read
  cache), `editorStore` (open note + autosave), `settingsStore`.
  After writes, await `syncLibrary(...changes)` with the affected domains.
  It coalesces native events and refreshes the same caches in memory. Guard
  lazy reads against late replies. Course, section and tag cascades can
  change an open note without changing its revision.
- The editor's autosave does not go through `syncLibrary`. `save_steps`
  reports `LibraryChange::NoteEdited`, for native listeners only, and its
  receipt says what moved (`taskLinks`, `features`). `applyEditorSave` in
  `libraryStore` then updates the one row, in the place a query would give it.
  A new sort or filter needs a look there (`editorSave.test.ts`).
- Launch opens the last note before the lists, because native reads are
  answered in order. Put nothing in front of it in `App.tsx`. A dialog goes
  through `onDemand`, which loads it at first use (never React's `lazy`, which
  adds 300 ms). Background work that can
  wait calls `typingRests()` first. Measure with `pnpm bench:open-type`, which
  does not stand for desktop timings.
- AI dialogs ask their question with `ChoiceGroup` (cards that each say what
  they do) rather than segmented controls or dropdowns, and show the sources
  with `Sources`. Check & correct and Visualize are the reference.
- Put every user-facing string in both `src/locales/en` and `src/locales/fr`,
  including error messages.
- Shell layout lives in `src/app/shell/`; the view → query mapping is
  `viewQuery.ts`, shared with export selection and the MCP search tool.
- Menu items, shortcuts, and chrome buttons all resolve to one id in
  `src/lib/commands/appCommands.ts`. The native menu bar is _generated_ from
  that table (`src/app/menuBar.ts` → `MenuAdapter` → Rust), so a new command is
  added there and nowhere else. Commands from later phases belong in the table
  too, with their `landsIn` phase — they render disabled.
- Backups and exports must never contain secrets. `LibrarySchema` has no field
  a key could occupy — keep it that way. Keys go through `SecretsAdapter`.
- MCP exposes no permanent deletion. Agents may archive or use recoverable
  Trash, but they cannot empty or purge it, delete library containers, or
  bypass optimistic concurrency checks.
- AI provider traffic goes through `src-tauri/src/ai.rs`, not the webview's
  `fetch`, so no provider host appears in `connect-src`. Prompts, parsing and
  provider definitions stay in `src/lib/ai/`; the transport only carries bytes.
  Anything a model returns is parsed through `src/lib/schema/` before it can
  reach a note, and AI writes go through `src/lib/commands/aiCommands.ts` with
  `source: 'ai'`.
- Optional Mistral web search (`mistralWebSearch`, default false) requires
  a separate Web selection per request in Ask knowledge mode or Agent.
  Only the user request goes to `/v1/conversations` with `store: false`.
  Parse provider references in `schema/webSearch.ts`. Web content is
  untrusted. Never give the model a URL fetcher. A web-assisted Agent
  plan requires review, including follow-ups, and rejects unplanned writes.
- Prefer failing loudly over a silent fallback. Unimplemented Rust commands
  return a named "lands in phase X" error rather than empty data.

## Status

Phases A–L are code-complete (P, 1.5, is in progress), apart from the explicitly deferred signing,
notarization, and signed-update work: foundation, the TipTap authoring surface, course
organization/search, versions/backups/exports, the AI core, the local MCP
server, the study features, bulk selection, and tasks. The MCP and in-app Agent
share 33 tools (the in-app agent adds two pseudo-tools of its own, `finish` and
`ask_student`, which are loop control rather than capabilities): the original surface plus tag discovery, native merging,
recoverable Trash/restore operations, bulk archiving, the five task tools, and
the eight of the agent's tier 2 (attachments and highlights, versions, and the
study features as tools), the graph's two mention tools, `find_related` (1.6), and `review_lecture`
(1.6, propose-only).
The tools that act on many notes take a `notes: [{ noteId, baseUpdatedAt }]`
list — `manage_tags` accepts both that and the original single-note form.
E adds the provider layer (Anthropic, OpenAI, Mistral, Albert API, Gemini, OpenRouter,
Ollama, LM Studio, custom), Keychain key storage, rewrite-with-diff-gate,
synthesis, and an Ask panel for questions about a note. F adds the authenticated MCP
surface, client setup, agent activity, versioned writes, and optimistic
concurrency protection. G adds mind maps (a real editor block that survives
every export), flashcards with Anki export, and note-to-podcast over macOS
system voices, onboarding, editable study artefacts, accessibility, performance
instrumentation, and release documentation. J adds tasks: a recurrence engine,
reminders that survive a quit, a Tasks view, tasks linked to notes both in the
inspector and inline, and saving a web page onto a note. K (1.1.0) adds word
completion from a per-course vocabulary, curated course terms, an AI
vocabulary review, and an on-demand paragraph check. L (1.2.0, importers and
calendars) adds importing a Markdown folder, an Obsidian vault or a Notion
export, with a preview, folder-to-course mapping, idempotent re-import and
provenance, and tasks to and from `.ics` calendars. M (1.3.0) adds lecture
recording anchored to the blocks typed during it. N (1.3.5) adds
transcription of any audio attachment. The 1.3.6 release adds the editor
context menu, selection-only AI correction/rewrite, title-area dialog close
controls, and shared main Gemini/Mistral keys for hosted speech. The 1.3.7
release adds editorial visualization plans: selective shallow mind maps and
relationship diagrams compiled locally from validated graphs. O (1.4.0) adds
the graph view and unlinked mentions. The 1.4.1 release adds configurable
graph settings and fixes AI link suggestions, cancellation, error recovery,
and dialog layering over the graph. The 1.4.2 release moves Mistral API
transcription and TTS to Voxtral 3 and Gemini API TTS to Gemini 3.8
Flash-Lite TTS, and adds direct Voxtral 3 dictation from a five-second hold
on the microphone; local TTS remains unchanged. The 1.4.3 release raises
AI output allowances to at least 8,192 tokens and visualization to 16,384,
with supported Mistral reasoning controls for diagrams and mind maps.
`docs/plan.md` tracks what is still open honestly — read it before assuming
something works.

Phase G notes worth knowing before touching it:

- A mind map node carries both `data` (the tree) and `svg` (the render from
  `src/lib/mindmap/layout.ts`). The SVG is what HTML, PDF, DOCX and Markdown
  export draw, exactly as `drawing` works — never re-render at export time.
  Reading one happens in `src/app/mindmap/MindMapViewer.tsx`, which portals to
  `document.body`: a `position: fixed` overlay rendered inside a ProseMirror
  node view is laid out against the editor's scroll container, not the window.
- Decks are not library entities and must not become them. They live in a note
  or in Anki, which is why G needed no `SCHEMA_VERSION` bump.
- A flashcard's `back` may be empty, and only for a cloze card — it is Anki's
  _Extra_ field, not the answer. `answerable()` in `src/lib/schema/` is the
  check that matters; requiring `back` rejected whole decks.
- TTS is `say(1)` behind `src-tauri/src/tts.rs`, writing 16-bit PCM at 22.05 kHz
  so `src/lib/podcast/wav.ts` can join segments by concatenating samples. Change
  one of those two and you must change the other. Every command in that file is
  `async` over `spawn_blocking` — a synchronous Tauri command runs on the main
  thread, and `say` on a paragraph freezes the window if it does.
- Tags are stored as `namespace:name` because that is what makes them
  facetable, and displayed through `tagLabel()` because `type:summary` is not a
  label. Query with `tagQuery()`, show with `tagLabel()`.

Phase I notes worth knowing before touching it:

- `uiStore.multiSelection` is authoritative whenever it is non-empty, and
  `selectedNoteId` then means only "the note the editor is showing" — the two
  can disagree, because the open note can be command-clicked out of a
  selection. A selection of one collapses to empty, which every consumer reads
  as "no bulk selection, fall back to `selectedNoteId`".
- Anything acting on one row that could mean the whole selection goes through
  `selectionFor(noteId)` — the note-list context menu and every sidebar drop
  target do. Do not read `multiSelection` directly at those call sites.
- Bulk writes call `applyNoteUpdate` (the refresh-free half of
  `updateNoteCommand`) and refresh the read caches **once**, at the end.
  Looping the public command re-runs the note list's query per note.
- Merge honours `input.noteIds` as the running order — the dialog seeds it from
  `mergeOrder()` and the student rearranges it, so re-sorting inside the
  command would discard what they arranged. Merge is shared with MCP and the
  in-app Agent; sources may be kept, archived, or moved to recoverable Trash,
  but never permanently deleted.
- `MAX_AI_SOURCES` caps synthesis, flashcards and podcast together. The count
  is refused in the dialog; the token budget comes back as `details.limit` so
  the message is translated at the surface rather than carried from the
  command layer in English.

Phase J notes worth knowing before touching it:

- Tasks _are_ library entities, unlike decks: they took `SCHEMA_VERSION` from 5
  to 7, with `V6` and `V7` in `src-tauri/store/src/db/migrations.rs` and a table in
  `db/tasks.rs`. All three legs of rule 3 moved together — keep it that way.
- Reminders are a thirty-second poll in `src/lib/tasks/reminderScheduler.ts`,
  not a `setTimeout` ladder: a timer does not survive the laptop sleeping
  between an evening reminder and the morning it is due. The first sweep after
  launch is also the catch-up, delivering everything already past as one
  grouped notification, and `remindedAt` is what makes each fire exactly once
  across a relaunch. Nothing runs while the app is closed, by decision.
- Exactly one occurrence of a recurring task exists at a time — completing it
  rolls the due date forward instead of closing it, which is what stops "every
  Tuesday" from materialising a hundred rows. The arithmetic in
  `src/lib/tasks/recurrence.ts` runs in local time on purpose: doing it in UTC
  moves an 08:00 task by an hour for half the year.
- Trashing a task takes its subtasks with it and restoring lifts them back.
  As everywhere else, MCP gets `trashed: true/false` and no permanent delete.
- Fetching a web page goes through `src-tauri/src/web.rs`, never the webview,
  and that is a security boundary rather than a transport preference: it
  refuses non-HTTP schemes, loopback, the private ranges, link-local and
  carrier-grade NAT, after resolution rather than before. `http://localhost:22600`
  is NotaBene's own MCP server, and a pasted link must not be able to drive it.

Phase K notes worth knowing before touching it:

- Only the curated half of a course's vocabulary is library data
  (`course_terms`, schema v8). What completion offers beyond it is harvested
  from the notes on demand in `src/lib/vocabulary/` and never stored — the
  same reason the search index is not in a backup. `rejected` terms are what
  keep a recurring typo from being harvested and offered back.
- `src/lib/vocabulary/text.ts` folds per code point and deliberately differs
  from `src/lib/search/fold.ts`. The completer cuts ghost text off a term by
  position, so a folded prefix must be exactly as long as what was typed, and
  the suggestion keeps the accents that search folding throws away.
- `WordCompletion` computes its suggestion inside the keystroke's own
  transaction (the editor re-renders on every transaction), shows one only
  after plain typed text, claims Tab only while a suggestion is visible (lists
  and tables indent on Tab), and stands aside during composition — macOS
  composes accents. `WordCompletion.test.ts` holds those lines.
- The harvest runs in slices of under a frame (`cache.ts`), never on a
  keystroke; the keystroke path is a binary search.
- Completion draws on three sources, merged in `rankCompletions`: the course
  index (cache), an index of the open note rebuilt in the plugin's `view`
  after a typing pause, and learned boosts from `learned.ts` (`localStorage`,
  never library data). `presence.ts` turns the Settings choice into every
  threshold at once; `configureVocabulary` invalidates the cache on change.
- Proofreading is a read like Define: corrections go back to the editor,
  which applies them as one transaction and refuses if the paragraph changed
  since it was sent.

Phase L notes worth knowing before touching it:

- Schema v9 added `notes.import_key` (`{source}:{key}` — a path for a folder,
  Notion's page id), `notes.imported_at`, and `tasks.import_key` for the
  coming `.ics` import. `createdAt` keeps the *source file's* date;
  `importedAt` is when NotaBene wrote it, and `updatedAt > importedAt` is how
  a re-import knows a note was edited here since.
- `src-tauri/src/folder_import.rs` is a security boundary like `web.rs`: it
  reads outside the `fs` scope, so it only reads under a root that
  `folder_import_pick` (the native panel, opened from Rust) recorded. Never
  add a command that takes a root from the webview.
- Readers (`src/lib/import/sources/`) write nothing and know nothing about
  courses. `plan.ts` is pure and decides everything — re-import matching,
  unique titles (shallowest path keeps the title), and **pre-minted ids**, so
  an in-batch link carries its target's id before either note exists.
  `applySourceImportCommand` only executes the plan.
- Foreign Markdown is parsed with `markdownToDoc(md, { wikiLinks: 'obsidian',
  resolveWikiLink })`; the default dialect stays NotaBene's `[[Title|id]]`.
  An alias is the node's `label` attr — presentation only; Markdown export
  drops it (`docs/export-fidelity.md`).
- `createNotesCommand` takes `BatchNoteInput` (id, importKey, importedAt,
  source dates). Keep those fields off `CreateNoteInput`, which MCP reaches.
- Clicking a `[[Title]]` with no id resolves by title first
  (`resolveWikiTitleCommand`) and only creates a note when none exists.
- The agent speaks native function calling where the provider table says
  `nativeTools`, and the JSON decision document elsewhere. Tool definitions
  are generated from `TOOL_ARGUMENT_SCHEMAS` in `lib/mcp/toolHandlers.ts` via
  `lib/mcp/jsonSchema.ts` — a new tool gets its definition by being in that
  table, never by a hand-written schema. Turns stay stateless (the compacted
  transcript as prose), reads in one turn run in parallel, writes in order.
  Measure a loop change with `pnpm eval:agent` before claiming it helped.
- On Mistral the agent's calls go to `/v1/responses` (`responsesApi` on the
  provider, `responses: true` on the call); every other feature and provider
  keeps its own wire. Responses bodies are recognised by shape (`output`),
  never by provider. The token ceiling counts reported `usage` where a turn
  gives one (`onModelTokens`), the estimate otherwise.
- Staged writes are validated against `TOOL_ARGUMENT_SCHEMAS` before they are
  recorded, because staging never reaches the handler. The third identical
  failing call in a row ends a run (`AgentStuckError`), as does the fourth
  identical read with nothing changed in between.
- A tool call that would change nothing is refused, never reported done —
  models loop on, or claim, a successful no-op. Validation messages carry the
  issue text (`invalidArguments`), because the message is what a model reads.
- `AGENT_PARAMETER_SCHEMAS` gives the agent stricter definitions than the
  handler parses (`manage_tags` with `notes` and `rename` required,
  `create_note` with `title`): GLM omits optional arrays of objects. Each must
  stay a subset of what the handler accepts. Measure with `pnpm eval:agent`
  on more than one model before and after changing a tool's shape.
- Reasoning levels per model live in `MISTRAL_REASONING` (`budgets.ts`),
  probed, because an unsupported level is a 400. Settings' *Automatic /
  Light / Thorough* map through these tables. A truncated agent turn is
  retried once at the lightest level, or with twice the room.
  `GEMINI_REASONING` holds Gemini Helium's levels, taken from Google's
  notes rather than a probe. They go out as `thinkingConfig.thinkingLevel`
  (`none` → `minimal`, `max` → `xhigh`). Google documents that field only
  for its Interactions API, so the generateContent spelling is unconfirmed.
  Helium defaults to `high`, so a call that names no level gets its `auto`
  level (`defaultReasoningEffort`). Mistral calls that name none still
  send none.
- Calendars (`src/lib/export/ics.ts`, `src/lib/import/ics.ts`) write `VEVENT`s
  in floating local time with `UID:task-{id}@notabene`; local midnight means
  all-day. Import is strict and bounded, maps only rules that fit the three
  presets (the rest import as one date, flagged), and keys tasks by
  `ics:{UID}`. Neither is reachable over MCP.
- A first run on an empty library shows `WelcomeScreen`: a feature tour
  plus import, the sample course (`runOnboardingCommand`), or empty. Help
  reopens it (`help.welcome`) with only the import.
  `firstRunPendingCommand` closes the first run quietly over a library that
  already holds anything. The e2e specs answer it through `e2e/app.ts`.
- `Recurrence.monthDay` is the anchor day of a monthly rule. The command
  layer sets it (`anchorRecurrence`) when a rule or due date is written and
  never on a rollover — that is what keeps the 31st from drifting to the 28th.

Agent review notes (1.5, plan §3.3) worth knowing before touching it:

- A plan waits for review only if `planNeedsReview` says so: the planner's
  `complexity`, more than four changing steps, or `trash_notes`/`merge_notes`
  — or `settings.agentReview === 'always'`. Otherwise the panel runs it as
  soon as it is planned, in the same busy session (`start` in `AgentPanel`).
- A follow-up (`followUpTo`) makes no planning call and never waits: its plan
  is the instruction with no promised tools, its scope and budget the
  parent's. "Keep going" is a follow-up of a run with `stoppedAt`.
- `finish.notNeeded` lets a run that rightly changed nothing pass the audit;
  keep it required in the tool definition.
- A note write reaches the model as `noteReceipt` (new `updatedAt`, opening
  and ending of the text), never the note itself: a long note's document tree
  pushed the change past the result limit and models re-read to find it.
- `markdownToDoc` reads any `> [!kind]` callout, with text on the marker line;
  `docToMarkdown` still writes only NotaBene's canonical form.

Run undo notes (2.1, plan §2.1 second track) worth knowing before touching it:

- `Restored` counts what an undo put back, and `UndoReport` says it for both
  agents. It is absent on runs undone before 2.1.
- What a run changed and how it goes back is decided in
  `core/src/note/undo/run.rs`, for the in-app agent and the student's own.
  `store/src/db/runs.rs` and the memory adapter only read rows and commit.
  A new writing tool must be in `Watch::new`, or its changes are not undone.
- `observeRun` before a call, `recordRun` after it, also when it failed.
  `undoRunCommand` takes the run back in one transaction and keeps the editor
  in step.
- A note changed since refuses the whole undo. A task, tag, section or course
  that moved on is left alone and listed in `undoKept`, with the reason.
- The journal's JSON is `AgentUndoJournalSchema`. Runs saved by 2.0 lack the
  `*After` rows and must stay undoable: keep new fields optional.

Agent tier 2 notes (1.3, plan §3.2 items 5–9) worth knowing before touching it:

- The study-feature tools (`generate_flashcards`, `synthesize_notes`,
  `visualize_note`, `define`) call the same commands as the dialogs, passing
  the *tool's* `CommandContext` through (`StudyWrite` in `studyCommands.ts`),
  so a write carries the run id and whole-run undo finds it. Their model cost
  reaches the run through `context.onModelUsage`, and `modelCallFits` refuses
  one that would not fit the ceiling *before* paying for it. Over MCP they
  need write access, because they spend the student's key.
- A run whose plan uses `organize`, `manage_tags`, `archive_notes` or
  `trash_notes` stages those writes in `run.changeset` (`agentChangeset.ts`)
  instead of making them. Ten notes or fewer apply as the run finishes; more,
  or an unfinished run, wait for Apply/Cancel in the panel. Applying goes
  through the same executor and journal, skips a note changed outside the run
  (`noteVersions` holds the run's own later versions), and re-checks scope.
  Section creation and tag renames are never staged — later calls need them.
- Near the provider's input limit the loop condenses its transcript into an
  `AgentProgress` summary (model-written, mechanical fallback) and continues;
  the ceilings still bound the run.

Lecture audio notes (phase M, plan §10.0) worth knowing before touching it:

- Capture is `MediaRecorder` in the webview behind `RecorderAdapter`
  (`src/lib/adapters/recorder/`); the file is Rust's. `recording.rs` appends
  each four-second slice in order and flushes it before answering, into
  `recordings/` under app data, and finishing copies it into the asset store
  without the bytes crossing IPC again. Whatever is left there at launch is
  offered back by `RecoveryPrompt`; nothing ever resumes the microphone.
- A kept recording is an ordinary attachment whose id is the recording id —
  minted before capture. Anchors carry that id, which is the whole link; no
  schema bump, and a new recording is always a new attachment.
- `audioAnchor` is a global attribute on paragraphs and headings
  (`LectureAnchors.ts`), set once when a block goes from empty to typed, only
  in the note the recording started in, never on paste or a large insertion,
  and not inherited on Enter. The extension is in every editor: without the
  attribute in the schema an editor would drop anchors on save. Exports ignore
  it.
- How the microphone is read lives in `settings.recording` (Settings →
  Recording): device, a gain stage behind a limiter in the capture graph
  (default ×2), automatic level, noise reduction. Transcription in 1.3.5
  (§10.3) has its section in that pane, not a new one. Never
  call CrispASR's `set_punc_model`: it downloads a model on first use.
- Markers are drawn only for recordings the player found on the open note
  (`lecturePlaybackStore`), which loads audio on first play, not on open.

Transcription notes (phase N, plan §10.3) worth knowing before touching it:

- Three engines: `apple-speech` (default) is macOS's `SpeechTranscriber`
  through `notabene-speech`, a Swift helper in `src-tauri/speech/main.swift`
  that `build.rs` compiles with `xcrun swiftc` into `binaries/` and Tauri
  bundles as an `externalBin`. `mistral-api` is opt-in, pinned to
  `voxtral-mini-transcribe-3-1`. `albert-api` is opt-in, using Albert's
  `whisper-large-v3` and the main Albert key. It sends 300-second WAV windows
  (under Albert's 20 MB limit) with `diarized_json` for segment timestamps;
  it omits `language` because Albert can translate instead of merely hinting.
  Hosted TTS pins `voxtral-mini-tts-3-1`
  and lists voices through the cursor-paginated `/v2/audio/voices` API.
  The CrispASR engines of `docs/archive/transcription-1.3.5.md`
  are not built; they stay gated on §13.1 and the model spike.
- Audio never crosses IPC. `asr_prepare` reads the asset by id, `afconvert`s
  it to 16 kHz mono (not TTS's 22.05 kHz — never share that path) in
  `asr-jobs/{id}/` under app data, swept at launch. Windows are cut in the
  quietest half-second before the nominal end. A hosted request carries
  `audio: { jobId, index }` and `ai.rs` builds the multipart body from the
  file itself — only to a `BUILT_IN_ORIGINS` host, never streamed.
- Never a fallback: a failing engine reports an `ASR_*` code, translated at
  the surface (`transcription.error.*`); it is never swapped for another.
  Nothing downloads except Apple's own language assets, on a click in
  Settings.
- The pipeline is `transcribeAttachmentCommand` for every engine. A hosted one
  gets `capabilities().parallel` windows at once through `lib/utils/pool.ts`,
  which aborts the others on a failure and waits for them. One retry per
  window, longer waits on a 429, cancel kills the helper (`asr_cancel`), release in `finally`.
  `confidence` is `null` where an engine has none, and only real numbers
  under 0.5 become review highlights.
- The lecture's vocabulary (`src/lib/transcript/vocabulary.ts`: accepted
  course terms, in turn the words of the slides it was typed beside and the
  lecture note's own, the course harvest; never a rejected term) goes to the engine as hints, then respells *doubtful* words
  that are near misses (≤ 25 % edits, not an inflection, two words may merge
  into one term, never a small word and the term itself). An elided "l’" is
  kept. Corrected words stay highlighted. Confident words are
  never touched. Both are behind *Use course vocabulary*.
- Recording level: automatic level is NotaBene's leveller in the capture
  graph (`mediaRecorderAdapter.ts`), never `autoGainControl`, which ramped
  from near silence over the first seconds of a real recording.
- A new transcript note anchors to a *copy* of the attachment whose id is
  minted before the note exists (`copyAttachmentCommand(…, id)`); the lecture
  and transcript are matched by backlink + shared `assetId`, never by
  attachment id. Appending anchors to the attachment already there.
- The UI is a popover in the lecture player, not a dialog, by the owner's
  choice — the one deliberate exception to the `ChoiceGroup` convention.
  The job lives in `transcriptionStore` and outlives the popover.
- Direct dictation (`recording.dictation`) is a separate, explicit hosted mode:
  a normal mic click still records; holding for five seconds shows a countdown
  and starts `voxtral-mini-transcribe-realtime-3-1`. Reclick stops and drains
  the final words. PCM goes from a self-hosted AudioWorklet through the native
  `dictation.rs` WebSocket bridge; no audio file or attachment is created.
  `dictationCommands.ts` validates text and inserts through a mapped editor
  caret, using normal autosave/undo. Navigation finishes dictation before
  flushing/leaving its note; recording and dictation exclude one another.
  Never reconnect, resume, or fall back automatically. The native bridge
  cancels abandoned sessions and bounds both audio buffering and final drain.

Graph view notes (phase O, plan §5) worth knowing before touching it:

- The graph is derived, never stored: `db/graph.rs` reads live notes and
  `note_links` on every open. `LibraryGraphSchema` is in the contract because
  it crosses IPC, not because it is library data — no `SCHEMA_VERSION` bump,
  and it must stay out of `LibrarySchema`.
- What counts as an unlinked mention is written once, in
  `notabene_core::mentions` (`src-tauri/core`): `db/graph.rs` runs it
  natively, `src/lib/graph/mentions.ts` through WASM. Whole title, whole
  words, case-insensitive, no title under four characters; duplicates go to
  the note `resolve_wiki_title_in` reaches and only live notes count, which
  the callers decide.
- `layout.ts` has no random numbers on purpose — the same library must settle
  into the same picture. Mentions are drawn but are not layout forces, so
  toggling them never moves a note.
- `usePanZoom` is shared with `MindMapViewer`. The WebKit gesture handling in
  it is the part that cost a release once; do not fork it.
- The canvas says nothing to a keyboard or a screen reader. The find field's
  results and the detail card's rows are the accessible path to every note;
  keep them real buttons. The view takes focus on open and traps Tab, because
  it covers a note that would otherwise keep receiving keystrokes.
- One click selects (detail card), a double-click or Enter opens. Escape backs
  out a layer at a time: find field, card, graph. The window keydown listener
  is in the capture phase so ⌘F and Escape are decided before the app's own.
- The graph has to say something with no links at all, which is how a real
  library starts. So: each course is a named, tinted patch (`regionCircles`),
  a dot's size is the note's length (`GraphNode.size`, then its links), a
  small library gets more room per note (`spreadFor`) and every note its
  name, and a strip above the stage says nothing is linked yet, counts the
  mentions it found unasked, and offers *Suggest links*.
- Two AI features do run in the graph, both writing nothing by themselves:
  the card's *Quick summary* (Ask at note scope with the question already
  asked; shown in the card, saved nowhere) and *Suggest links*
  (`suggestLinksCommand` → `requestLinkSuggestions`). The model names notes
  by position in the list it was shown, never by id, and anything that does
  not map back to two different, unlinked notes is dropped. Accepting one is
  `acceptSuggestedLinkCommand`: a "See also" line at the foot of the note,
  `source: 'ai'`. These suggestions remain separate from local embeddings.
- AI in the graph is otherwise three hand-offs:
  *Synthesise* (the note and its links go to `SynthesisDialog` through
  `uiStore.aiSources`), *Ask* (opens the note with Ask's `linked` scope), and
  *Link them with the agent* (drafts a task into `uiStore.agentDraft`; the
  student still asks for the plan). Each button is absent when no provider
  can serve it — the graph is complete without AI.
- `linked` is an `AskScope`, but only Ask offers it. The agent shares the
  scope control and reads it as `note`. At that scope retrieval never
  searches: the candidates are the links alone.
- `find_mentions` and `link_mentions` are the agent's (and MCP's) way to link
  mentions. `linkMentionsCommand` checks every `baseUpdatedAt` before writing
  anything, and writes a note once however many links it gains.
- A layout is reused when only mentions change, and warm-started when the
  same notes gain a link. A warm picture is a continuation of what was on
  screen, not the canonical one; reopening the graph gives that.
- `linkMentionCommand` only replaces a mention that sits inside one text node,
  and never inside code or a web link. It refuses the rest (`not_supported`)
  rather than guessing at marks.
- *Close in meaning* (`store/src/db/semantic/neighbours.rs`,
  `library_meaning_graph`) compares one vector per note, its passage 0 —
  the excerpt Related notes scores — within one language, never linked
  pairs or transcripts. The cut-off is relative to the library (mean +
  1.5σ, top three per note, at most 8,000 pairs), never an absolute
  floor: query and note scales differ by language. Two streaming passes;
  never hold a score per pair. A separate opt-in read beside the graph,
  `null` without a sentence model; the view says that, and *still reading*,
  in words. Its curves are drawn, not layout forces (`meaningLinks`), and
  are not AI suggestions: *Link* on the card writes `source: 'user'`.

Lecture notes (phase P, 1.5, plan §4) worth knowing before touching it:

- Schema v10: `courses.meetings_json` (the timetable), `courses.lecture_recording`
  (`ask`/`always`/`never`), `courses.lecture_notify`, and `notes.lecture_key`.
  All three legs moved together; a v9 library reads as no timetable, *ask*, off.
- A meeting is a **dated session by default** (`from === until`); a weekly
  series is the exception. That came from a real school export (one event per
  session, course in `CATEGORIES`, title in `SUMMARY`, re-imported weekly), not
  from taste — do not "simplify" it back to weekly-only.
- Times are floating local minutes, dates floating `YYYY-MM-DD` (`localDay`).
  `end` is 23:59 at most: iCalendar has no `T240000`.
- `src/lib/import/timetable.ts` is pure and keys sessions by `ics:{UID}`: a
  re-import adds, moves and removes (cancelled) sessions, never moves one
  between courses, and never touches a lecture note. Deadlines stay tasks.
- `lectureKey` is written only through `BatchNoteInput` (`lecture.start`);
  keep it off `CreateNoteInput`, which MCP reaches. MCP reads meetings through
  `list_courses` and has no timetable write.
- The Now line and the lecture notification ride the reminder poll
  (`sweepLectures`), plus a pass on every courses change. The notification has
  no catch-up, unlike reminders.
- The review (`src/lib/review/`, `lectureReview.ts`, `reviewCommands.ts`) only
  ever **inserts** into the student's note and marks only the transcript.
  Positions go to the model and back; anything kept is a `UnitLocator`, found
  again at write time, and skipped when it is gone — never guessed.
- An appended transcript is recognised by its heading (either locale) *and*
  its unanchored provenance line. Change what `writeTranscript` writes and
  `transcriptSections` / `isTranscriptNote` change with it;
  `reviewCommands.test.ts` runs the real transcriber to hold that.
- A missed point's `audioAnchor` is on the paragraph inside the callout, and
  names the lecture note's own recording, never the transcript copy's.
- Two windows at once on a hosted model (`lectureReview.ts`). Rows land through
  `onFindings`, and one on screen is never taken back. *Stop* or a failure
  keeps them, with `read` under `windows`. Apply waits for the last window.
- Do not filter missed points by closeness to the note: measured in 2.1, a new
  point on the same subject scores like a repeat (plan §2.1 step 5).
- Accept only stages; `applyReviewCommand` writes everything at once (one
  version per note) and `undoReviewCommand` takes it all back or refuses.
- *Refusals* (2.1, `src/lib/refusals/refusals.ts`) hold what the student turned
  down: ids and folded words in `localStorage`, like `learned.ts`. Never put them
  in a backup, a prompt or a tool's answer. Filter a list after it is made, and
  only in what the student sees: `find_related` and `review_lecture` ignore them.
  Each kind stops its own suggestion and no other. Say how many were left out
  wherever a model was asked.
- `TranscriptEdits.ts` reports a transcript paragraph when the caret leaves it.
  `transcript/fixes.ts` reads the change: a respelling put back is refused, and
  the third same fix offers the term. An agent's edit must never reach it.
- The review has no `AI_FEATURE_MIN_CONTEXT`: `reviewBudget` sizes its windows
  for an 8k model and reserves the answer's room. Measure prompt changes with
  `pnpm eval:review`, and flashcards and synthesis with `pnpm eval:study` on a
  folder of exported notes.

- A missed point's `missed`/`stressed` overlap is asked for in the prompt; the
  numbers behind it, per model, are in plan §4 item 4. Mistral's schemas go
  unstrict, so a strict endpoint has not seen this one.
- `slideAnchor` (`{ attachmentId, page }`) sits beside `audioAnchor` in
  `LectureAnchors.ts` under the same rules, and needs no recording. Both must
  be stripped on paste; a third would have to be too.
- `uiStore.slides` is layout and belongs to one note: ask `visibleSlide()` (or
  `slidesShowing`), never `slides !== null`. It shares the inspector's place,
  so `setInspectorTab` and `toggleInspector` put it away. Nothing in
  `SlidePane` may take the caret — the student is typing.
- Slide text reaches the review for spelling only, out of the transcript's
  share of the window, and only when there are slides.

- Schema 12 adds only derived PDF page data (`db/pdf_index.sql`). Keep it
  out of backups. The UI opts into page hits with `pdfPages`. Agent and MCP
  searches stay note-only. Rebuild on attachment changes, launch and restore.
- Subscribed calendar feeds check over HTTPS at launch and by request.
  Keep URLs in SecretsAdapter, mappings local to the library directory and
  changes behind review. Never log the request or include URLs in errors.
- Regenerate the document type fixture from `src-tauri` with
  `NB_GENERATE_DOC_TYPES=1 cargo test -p notabene-core generated_document_types`.
  The contract test checks both directions against Zod. Zod remains authoritative.
- *Hybrid search* keeps text paging and counts independent of the local
  index. The interactive list appends meaning matches after its last text
  page. Palette suggestions and MCP `search_notes` with `semantic: true`
  fill unused slots. `store/src/db/semantic/search.rs` reuses note filters
  and excludes lexical hits before ranking on a separate SQLite reader.
  A summary with `semanticBlock` carries a meaning match. Positive values
  are one-based transcript blocks. Zero denotes a note or a `pdfHit` page.
  Saved searches, view exports and default MCP queries keep text semantics.
  Use `textResultCount` for view exports. Explicit selections can include
  suggestions. Search results and Ask citations share `openSearchHitCommand`.
  Passage index v2 stores ordinals internally. Resolve them to snippets and
  transcript anchors before IPC. Index up to 32 prose windows, 128 transcript
  windows and 16 per PDF page, each up to 800 UTF-16 units. Version the cache
  key when segmentation changes. Keep the first Related excerpt stable.
  Ask at course or library scope adds meaning matches to its text
  candidates. It sends the question whole, since the reader refuses
  `textMatch: 'any'`. Matches fuse by rank at `MEANING_SHARE`. Meaning-only
  rows stay out of the text min-max. A note found both ways keeps both
  signals. When a matched transcript passage is too long to send whole,
  Ask sends the blocks around `semanticBlock`. `lectureMoment.ts` adds the
  start time and last recorded slide page to a prompt copy before packing.
  Standalone transcripts match the parent recording by asset within scope.
  Cite only retained blocks. No PDF text is sent. Without a named passage,
  an unheaded note is never sliced. `note` and `linked` never ask the
  reader.
- *References in Ask* (2.1, `lib/ai/citations.ts`): with `citations: true`,
  each block sent carries `[^n]` above it and packing counts it. Web sources
  keep `[1]`. `resolveCitations` drops what names nothing sent and renumbers.
  Keep `cited` for the screen: history, copies and saved notes take `content`.
  While streaming, `streamedText` hides unchecked numbers. `findBlock` finds
  the block again after an edit, or nothing. The reminder beside the question
  is measured: without it, models drop references from their second answer on.
- A follow-up's subject comes from `turnQuestion` for search by meaning and
  `deriveTurnKeywords` for words. Their rules differ on purpose.
  `accuracy.rs` builds the same joined question for `meaning-hits.json`.
- Keep guide and sources before the question in every prompt, and nothing that
  varies above them. Set `cacheKey` only where the same prefix is sent again:
  `protocols.ts` turns it into each provider's documented field, or nothing.
- An AI wait shows its stage (`reportStage` on the run's signal, `useAiStage`
  or `useStageLabel`) and a *Stop* (`ai.stopRun`) that answers at the click.
- The 2.1 accuracy sets are `src/lib/eval/accuracy.json`, frozen. Tune on
  `development` only, and never print a `held` case. `meaning-hits.json` is
  written by `accuracy_baseline` (`mcp/native/accuracy.rs`) with the Mac's
  sentence models. Rewrite it when search by meaning changes.
- *The search model* (2.1, `settings.searchModel`, Settings → General) is
  Apple's by default, multilingual-e5-small (`semantic/e5.rs`) or Mistral
  Embed (`semantic/mistral.rs`). `src-tauri/src/semantic.rs` owns the choice,
  the one indexing thread and the status. Rust reads the setting at launch, and
  `search_model_choose` changes it. No model stands in for another: with a
  `problem`, search finds words only and Settings says why.
  - Apple's is macOS's *contextual* model (`NLContextualEmbedding`, one model
    for both languages), pooled over the telling words in `speech/main.swift`
    after taking away each language's average over ordinary sentences. A
    change there moves every vector: change `recipe` with it. A Mac without
    that model uses the older pair of sentence models until the student asks
    macOS for it in Settings (`search_model_get_apple`). Nothing asks unasked.
  - Each model has its own rule in `db/semantic/cutoff.rs`. A match is judged
    by its lift over the median of the notes in the question's language, not
    by a fixed score. Only Apple's older pair keeps fixed ones. Apple's lift
    grows with the library. Tune on `development` (`NB_SEARCH_MODEL`, see
    `accuracy.rs`).
  - e5's vectors carry the language `mul` and are stored as `en`, because
    the column's CHECK predates them and a schema bump would lock 2.0 out.
    Mistral's carry a language guessed from small words (`related::language`),
    for the median only: both models compare across languages
    (`cutoff::multilingual`).
  - Questions have a warm process of their own (`ANSWERS`), closed after 30
    idle seconds. The last 32 question vectors are kept. `typed` on
    `semanticNotes` marks a field being typed in, where a question no longer in
    the field is dropped before the model. Ask and MCP never set it.
  - What follows the text rows is `semantic::supplements`: first notes with
    most of the words (`semantic/words.rs`, `mostWords` on the summary, only
    when no note has them all, no model needed), then notes close in meaning.
    Ask drops the first kind, since it searches words itself.
  - *Did you mean* (`db/spelling.rs`) proposes words of the library when a
    search finds nothing. It is offered, never applied, and leaves quoted
    phrases, exclusions and filters as typed (`applyCorrections`).
  - e5 is never bundled. `download.rs` fetches pinned, hash-checked files on a
    click. The NotaBene binary runs it as a helper (`--search-model`, like
    `--mcp-stdio`), about 600 MB while open, closed after 30 idle seconds. A
    question goes before waiting passages.
  - Mistral receives the library: nothing may select it but the student's
    button. The address is fixed, the key is read from the Keychain in Rust,
    the Trash is never sent, and edits wait for a 30-second pause.
  - *Related notes* asks Apple's helper on a miss only when Apple's is the
    chosen model. Otherwise the lexical list stands. After the shared-word
    rows come those `close` in meaning (`neighbours::close_to`, reason
    `close_in_meaning` for agents): one rule for every model, in standard
    deviations of the note's own scores.
- *Related notes* (Links tab, `src/lib/related/`, `relatedCommands.ts`) is a
  local read. The speech helper can filter lexical matches with on-device
  sentence embeddings (bounded excerpts over stdin, no downloads).
  Schema v13 keeps derived vectors in `store/src/db/semantic.rs`, outside
  the backup envelope. Source generations invalidate stale jobs, including
  after restore or PDF replacement. `src-tauri/src/semantic.rs` runs the
  worker outside the save path. The Swift embedding worker stays warm for
  30 seconds of idle time. Reuse complete same-model, same-language
  shortlists by excerpt digest. Ask the warm question helper for misses.
  Missing models fall back to lexical ranking. It never lists what the tab already
  shows, and a transcript, whole or appended, is on neither side. Every row
  carries its reason. If three candidates share an identical body, only
  their titles contribute shared terms. The inspector, Agent and native MCP
  share `core/src/related.rs` through WASM and native calls. Keep the frozen
  parity corpus. Search column weights live in `core/src/search.rs`. SQLite
  runs FTS5 and the memory adapter approximates it for browser tests.
  The labelled corpus is `related/fixtures.ts`; never tune
  on the `held` half. Run `cargo test --lib semantic_related_development --
  --ignored --nocapture` in `src-tauri` for the offline development comparison.
- A large untrusted value goes through `overBounds` (`schema/bounds.ts`) before
  Zod: Zod walks every element, and 4.6.6 would too for unbounded arrays. A new
  boundary needs the check. Tool calls get it in `executeToolHandler` and, for
  staging, in `executeAgentTool`.
- `e2e/transcription.spec.ts` fakes the recorder and speech helper by patching
  the adapter objects in the page. Keep it that way: no test switch ships.
- Paid evaluations are the owner's money: estimate, ask, and run the affected
  cases on the default model only.

Sources notes (1.6, plan §5) worth knowing before touching it:

- A library with a newer `user_version` opens read-only (`Store::open`), with
  `newerLibrary` on the access status. Backups and restores refuse it too: an
  archive made by an older build drops fields and then rotates good ones out.
- A wiki link can name a note that does not exist (purged, or later in the same
  import). `rebuild_links` stores it unresolved, never the id; a batch calls
  `resolve_id_links_in` at its end. Anything new that writes many notes must too.
- `find_related` wraps the inspector's read (`findRelatedForToolCommand`) and
  adds what the Links tab shows separately — links both ways and mentions —
  because a model does not see the tab. Every row carries `reason`. A narrower
  run gets its rows filtered in `enforceScope`, as `find_mentions` does.
- Highlights made elsewhere are read through **pdf.js** (its worker), not a
  Rust parser. pdf.js has no `/NM`, so identity is `foreignKey` — subtype,
  page and boxes rounded to whole points. Schema v11: `origin`, `externalKey`,
  `importedAt` on a highlight, `importedAnnotationKeys` on the attachment.
  The rules are `lib/pdf/annotationMerge.ts` and only there: edited here
  (`updatedAt > importedAt`) wins, a key with no highlight is a deletion that
  stays deleted, and a second read of the same file writes nothing. A key the
  *file* dropped is released, or one wrong copy would lose it for good. A
  replacement is read before it is stored, and every highlight write goes
  through `updatePdfAnnotationsCommand` (a change to the current list, never
  the caller's copy of it). Text under a mark is cut by real glyph widths. Test the
  reader on a real file with the legacy build (`pdfAnnotationImport.test.ts`);
  jsdom's `Blob` has no `arrayBuffer()`.
- The Rust agent policy in `core/src/agent/` builds prompts, chooses
  response candidates, defines skills and advances the run. Desktop turns
  use `agent_step` and browser tests use the same Rust via WASM. TypeScript
  owns provider I/O, transcript updates, Zod validation and user interaction.
  Keep scope, staging, budget reservations and the undo journal around
  `agent_read` and `agent_write` in `agentCommands.ts`. Preserve the run ID
  on writes. Only an explicit null write receipt delegates to the editor.
  An IPC error must never cause a retry. `VITE_AGENT_LOOP=typescript` selects
  the fallback loop and handlers during parity testing. Run
  `pnpm test:agent:parity` for both offline suites. Stop before editor
  dispatch discards provisional Undo entries. Keep committed receipts
  even when Stop arrives while a native write is in flight.
- `lib/ai/agentToolkit.ts` picks the definitions a run is sent: its plan's tools,
  their companions and three reads. `more_tools` brings in another during the
  same turn. It is not a permission: scope and handlers still decide. A new tool
  needs a line in `PURPOSES`, the planner's guide.
- A refusal's way out (`next`) is written once, in `core/src/agent/advice.rs`, for
  both agents and the external server. Keep the message itself as it is: the
  parity corpus holds it.
- `skillOpening` names the reads a skill's run makes before the model is asked.
  The procedure must also work without them, for the student's own agent.
- A skill (`lib/ai/agentSkills.ts`) is a fixed plan plus a procedure sent
  only when picked — never in the tool guide or a definition. It makes no
  planning call; `planNeedsReview` still decides the gate. `run.skill` names
  the run in the panel, because `run.instruction` is the English procedure.
  The review is not a tool: *After the lecture* ends on a button, not a call.
- `PlanProgress` ticks a step when every tool it promised has succeeded — the
  completion audit's own test. Keep the two the same.
- Ask and the agent are one surface with two modes, built from
  `app/ai/AiPanelParts.tsx` (mode tabs, intro and facts, starter cards,
  waiting line, composer). Change the shared piece, not one half. The mode
  tabs are pressed-state buttons because the inspector's tab is a radio
  already named "Ask".

- `review_lecture` (MCP and agent) is **propose-only**:
  `reviewLectureForToolCommand` returns rows with `why` and `at` and
  `written: false`, and there is no tool that applies a review — by the
  owner's decision, over MCP as in the app. It refuses a note without a
  transcribed recording before any model call, in words a model can act on.
  It is several model calls, so `modelCallFits` prices it from the prompts it
  would send (`estimateLectureReview`) and holds that price while it runs;
  spending is reported per exchange (`AiRunOptions.onUsage`, failures too);
  its result gets a note body's room in the transcript. And MCP asks for write access, like `define`.
- `find_related` is measured on the labelled corpus by
  `related/findRelatedTool.measure.test.ts`, separately from the inspector's
  list, because the tool adds links and mentions. Floors, not targets.

- The agent evaluation runs through `ai/agentEvaluationRunner.ts`, shared by
  the paid `pnpm eval:agent` and the free `agentEvaluationOffline.test.ts`
  (a scripted model over the JSON decision path). Estimate before any paid
  run (`NOTABENE_AGENT_EVAL_ESTIMATE=1`; recalibrate `ASSUMED_TURNS` from
  new figures), cap it (`NOTABENE_AGENT_EVAL_MAX_TOKENS`), name the cases;
  an unknown case id is an error. The corpus has one picture
  (`fixtures/agentEvaluationImage.ts`, content-addressed).
  Both suites mock the same platform modules
  (`fixtures/agentEvaluationBrowser.ts`) and nothing above them: a case that
  cannot pass in jsdom has to fail in the free one.

Document helper notes (1.6, security finding 12) worth knowing before touching it:

- AnyDoc, pdf-inspector and the Markdown renderer run in `notabene-docparse`
  (`src-tauri/docparse/helper`), a child process per conversion. The app links
  only `docparse/client` (protocol + supervisor) and must never link a parser
  again: that is what makes an abort or a stack overflow a named error
  (`parser_crashed`, `parser_timeout`, `parser_unavailable`, translated as
  `import.parser*`) instead of the end of the app. No in-process fallback.
- Bytes go over stdin (header line, then exactly `length` bytes); the helper
  never opens a path. Input, header, output and time are bounded in
  `docparse/client/src/protocol.rs`; stderr is drained; the environment is
  cleared. Cancel (`document_import_cancel`, an `AbortSignal` in the adapter)
  and quit kill the child.
- `build.rs` builds the helper with a nested `cargo build` into
  `target/docparse-helper/`. The separate target directory is what keeps it
  from deadlocking on the outer build's lock; do not point it back at
  `target/`. The result is copied to `binaries/` for `externalBin`.
- The crash tests (`docparse/helper/tests/supervisor.rs`) play the failing
  helper with this test binary re-run on one ignored test. Keep stand-ins
  there; nothing in the shipped helper may crash on request.
- Vision OCR stays in process and PDF pages are still rasterised by pdf.js in
  the webview; only parsing moved.

Live transcript notes (1.6, **off by default**, gated on the owner's
microphone checks and battery spike) worth knowing before touching it:

- `notabene-speech live` reads framed PCM on stdin (u32 LE byte count, then
  16 kHz mono s16; 0 ends) and prints `ready`, `volatile`, `retract`, `final`,
  `done`. It stops reading when it is 30 s behind `volatileRange`: the
  analyzer itself buffers without bound, so nothing else is backpressure.
  `asr/live.rs` owns the child: bounded queue (128 frames of ≤ 64,000 bytes),
  idle, start, write and drain deadlines (drain runs from the *request* to
  stop, which a helper that stopped reading cannot delay), kill on cancel and quit, and every line is
  rebuilt by `checked_event` before it is used. Each final is appended to
  `recordings/{id}.transcript.jsonl` and flushed *before* it is shown, and
  so are the undecided words every 2 s, because a final can be a minute in
  coming. At Stop the file, not the channel, is what the note is written from.
  Its first line names the note and locale, so text whose audio was kept but
  which never reached a note is written at the next launch
  (`resumeLiveTranscriptsCommand`).
  `recording_finish` keeps that file (the webview writes the note, then
  `asr_live_discard`), `recording_discard` removes it, and the recovery
  prompt offers it with the audio.
- Off means off: `recordingStore` passes no `onPcm`, so the recorder opens no
  tap and nothing differs from 1.5. On, the tap is a second consumer of the
  captured stream in a 16 kHz context of its own (the dictation worklet);
  the `MediaRecorder` graph is untouched and stays the source of truth.
- The feed buffers until the helper is up so the helper's zero is the
  encoder's; any failure ends live text only (`ASR_LIVE_*`, translated as
  `liveTranscript.failure.*`). No restart, no hosted fallback, no
  *Automatic* language, and dictation excludes it on both sides.
- At Stop the finals go through `writeLiveTranscriptCommand` — the batch
  writer, paragraphs, vocabulary pass and highlights. The strip never takes
  the caret (prevented mousedown). `e2e/live-transcript.spec.ts` fakes the
  platform by patching adapters in the page; `pnpm eval:asr` measures live
  against batch on the Mac.

Your-own-agent notes (2.1, plan §2.1 second track, **experimental**) worth
knowing before touching it:

- The student's own Mistral Vibe, Codex or Antigravity, spoken to over ACP from
  `src-tauri/src/agents/`. `settings.agentEngine` says who works in Agent mode
  (`notabene` by default), and `AgentPanel` loads `OwnAgentPanel` only for
  another engine. Neither agent ever steps in for the other.
- Claude Code has no engine here because of Anthropic's terms (owner). It
  reaches the library over external MCP, with the Claude app. `mcp/setup.rs`
  writes both entries and removes them. The Claude app skips servers given by
  address, so `mcp/stdio.rs` is the program it starts: the NotaBene binary with
  `--mcp-stdio`, which passes messages to the open NotaBene and opens nothing.
- An engine with `tried: false` (Antigravity) is built from its documentation
  and the interface says so. Set it to true only after a conversation with the
  program itself, and teach `is_ours` how it names our tools.
- Every message carries its scope (`useAgentScope`, shared by both panels). A
  chat starts with an empty one, so a message without a scope reaches nothing.
- Model and effort are the engine's own options, found by category
  (`options.rs`), chosen between turns and remembered in `ownAgentPicks`. The
  asking mode is checked after each choice.
- There is no plan review, so the card is the review. `acpChange.ts` puts a
  call into words, and an argument it does not say makes it `complete: false`,
  which opens the call itself on the card. Give a new tool or argument words
  there.
- `e2e/own-agent.ts` fakes the adapter in the page.
- Nothing runs before a click. `acp_engines` only looks at files; `acp_check`
  opens an empty session, sends no prompt and deletes the session. The webview
  names an engine, never a program or a path.
- `process.rs` owns every engine: cleared environment (the allow-list is in
  `discover.rs`), a 0700 folder outside the library, its own process group,
  killed on drop and on quit. Its error output is discarded, because it can
  quote a note.
- Every engine opens in a permissive mode. Set `ask_mode` from `registry.rs`
  and refuse an engine that lacks it. Codex still reads any file unasked
  (`reads_without_asking`), and the interface must say so.
- A chat reaches the library through `access.rs`: the external server's own
  handler on a private port and token, behind `Desk` (`permission.rs`). Every
  call passes there. A new MCP tool is refused in chats until `group()` sorts
  it, and a new id argument needs a look at `scope.rs`; tests fail until both.
- `session.rs` owns the connection in one task and hears everything in order.
  Rust keeps the chat, and the window merges `acp-chat` updates by version
  (`acpStore.ts`), so a turn goes on while the window is closed.
- Chats are kept by `history.rs`: one file each in `agent-chats/` in app data,
  by library folder, never in `LibrarySchema`, a backup or an export. No token
  is in them. The file name comes from the window, so it goes through `is_id`.
- A kept chat is a view with `state: 'saved'` and no engine. Sending starts one
  with `session/resume`, then `session/load`, then a new session that is given
  the end of the conversation (`Notice::Forgotten`). Vibe finds a session only
  from the same working folder and the tools under the same alias, so both stay
  with the chat. The port, the token and *Allow for this chat* never do.
- `Chat::leave` ends a chat and gives up its file. Go through `Agents::end`
  before reading, resuming or deleting, or two writers meet.
- The external server refuses a session to any program an engine started
  (`Groups::holds`), because 2.0 wrote NotaBene into Codex's and Vibe's own
  settings. Keep that check when touching `mcp/server.rs`.
- Scope and *Allow note changes* count in the middle of a chat: a wider scope
  ends *Allow for this chat*, and `acp_read_only` locks the open `Desk`.
- Text the student approves, or that an engine wrote, goes through
  `AiRichText` with `whole`: link addresses written out, toggles open.
- Each turn has a run id. `Desk` journals every change under the turn that
  asked for it, also when its card is answered later, and holds one write at a
  time so the journal is exact. A write that goes through the window carries
  the id in `client.runId`. The study tools do not yet, so they stay off.
- A call counts as ours only by the fields the engine's program writes
  (`is_ours` in `transcript.rs`), never by a title. Ours are answered *once* and
  decided on our card. Codex may ask in a question that stands alone, with
  `rawInput.serverName`. A question with several *allow once* answers is
  declined, never answered with the first. The engine's own tools get a card each time, without
  *Allow for this chat*.
- An engine that leaves the asking mode, or does not stop within ten seconds,
  is ended. What it changed can still be undone.
- What the agent is told is in `context.rs` and the `chat` prompt of
  `core/src/agent/prompts.rs`. The open note is named only if the chat may
  reach it.
- `get_app_state` has its own description and notice in a chat (`access.rs`,
  `scope.rs`). The external server's told a real model that no window was open.
- A turn may end with a card still open: Codex's models write programs, and a
  slow one ends the turn. `Desk::end_turn` marks such cards late, so that the
  agent is told. A no to an engine's own tool may end its turn
  (`Notice::Refused`).
- A card (`preview.rs`) is built from the call that will run, and a call that
  cannot succeed is refused before asking. Past `Patience` the agent is told to
  end its turn, the card stays, and a late answer still runs the call
  (`Event::Settled { late: true }`). Never raise `Patience` past what the engine
  was measured to wait.
- `cargo test --lib real_vibe -- --ignored --nocapture` drives the installed
  Vibe against it with a scripted model and no account, and `real_codex` the
  installed Codex. `paid_codex` is one real turn on the developer's account: it
  needs `NB_PAID_CODEX=<model>,low`, and the owner's OK.
- Errors are `ACP_*` codes, in `schema/acp.ts` and both locales.
- `cargo test --lib real_engines -- --ignored --nocapture` starts the installed
  engines on the developer's account, without a prompt.

Web demo notes (`VITE_DEMO=1`, deployed by `vercel.json`) worth knowing before touching it:

- It is the browser build on the memory adapters, with AI and desktop-only
  features left out. It keeps nothing, by decision (plan §1): never give it
  durable storage or an API key field.
- `src/lib/platform/demo.ts` is the only switch. `hiddenInDemo(id)` decides
  per command; a new command that needs Rust or a provider goes in its list
  (`ai.*` is covered). It is the first import in `main.tsx`, because it
  clears an earlier visit's `localStorage` before any store reads it.
- `isDemo` gates behaviour. Code that must stay out of the desktop bundle
  sits behind the bare `__DEMO__` constant and a dynamic import.
- Wording that is untrue in a page is replaced key by key in
  `src/locales/*/demo.json`. The sample library is `src/lib/demo/`, in both
  languages with the same shape; `demo.test.ts` holds both.

## House rules

- Match surrounding style; keep comments purposeful — explain _why_, not _what_.
- Do not commit or push unless asked. Default branch: `main`.
- Keep changes scoped and update the phased plan when work changes status.

Year-library notes (1.7, plan §6) worth knowing before touching it:

- Assets reach the webview through `nbasset://` (`asset_protocol.rs`), never
  base64: GET only, an existing 64-hex id, `Range`, the stored MIME through
  `safe_mime`. Only `adapters/` knows the scheme; the memory adapter keeps
  `blob:` URLs, so revoke only those. CSP has it in `img-src`/`media-src`
  and nowhere else. `assets_put` and `recording_append` take raw bodies.
- A backup, check or restore is a `Job` (`backup.rs`): progress on
  `backup-progress`, stop through `backups_cancel`. A stop is `cancelled`,
  never a recorded failure. Desktop `backups_restore` owns the verified
  safety archive and checks cancellation before import and before commit.
  The preview migrates legacy metadata through the Rust core before Zod
  validation. Restore refuses a changed archive or a concurrent library edit.
- The graph settles in `layout.worker.ts` from 200 notes up
  (`graph/settling.ts`); the same `layout.ts` runs on both sides, so there
  is still one layout.
- `src-tauri/src/db/year_benchmark.rs` writes the year fixture to a new
  folder (`NB_YEAR_LIBRARY`), never an existing library. Webview rows are
  `notabene-*` entries through `src/lib/perf.ts`; add a row there, not a
  bare `performance.measure`. For the M3 title-edit row, use
  `pnpm bench:mcp held` and `pnpm bench:mcp native` only on the disposable
  year fixture (§9.2). The native completion drains existing store events
  without replaying the write. Keep timing details free of titles and IDs.
- Compaction (`compact.rs`, `recordingStorageCommands.ts`) writes a new
  asset, repoints every attachment on the old one, then collects garbage;
  it refuses a re-encode whose duration differs by over a second.
- Empty, loading and error states are `StateMessage` from the glass kit.
- `pnpm bench:library` times the graph, an import and a PDF in a browser. A
  change to `layout.ts` for speed must give the same positions bit for bit.
- A restore shares one drive flush per batch (`RestoreBatch` in `backup.rs`):
  bytes first, then names. Never name a file before its batch is flushed.
- Notes go to PDF through `renderPdf`, in a worker. Do not call `notesToPdf`
  on the page. pdfmake reads PNG and JPEG only: `pdfImage` converts the rest.
- Why something is suggested is a string under `why`, drawn as `.nb-why`. A
  list whose rows can leave through a menu uses `useRowFocus`.

Core notes (1.8, plan §7) worth knowing before touching it:

- `src-tauri/core` (`notabene-core`) holds rules with no Tauri and no I/O:
  the document model in serde, document text, search and vocabulary folding,
  mentions. The app links it natively; `src-tauri/core-wasm` (its own
  workspace) wraps it for the webview, built by `pnpm core:build` into
  `src/lib/core/wasm/`, which is committed. `freshness.test.ts` fails when that
  bundle is older than its inputs. The build pins Rust 1.96.0 to keep its
  Unicode casing on version 17. Rebuild the generated output from the source.
- Nothing outside `src/lib/core/` imports `./wasm/`. `src/lib/core/index.ts`
  waits for the WASM at import (top-level await, fetched — Chrome will not
  compile it synchronously); Vitest reads it from disk via `load.node.ts`.
- Zod stays authoritative. `doc.rs` accepts what `NoteDocSchema` and
  `DocNodeSchema` accept; `contract.test.ts` holds that on every fixture. The
  one difference is deliberate: JSON nested past 500 is refused before
  parsing, where every boundary's `overBounds` already refuses it.
- WASM pays only where the work is large and the data small: the mention
  index is ten times the TypeScript matchers, but a document crossing the
  boundary costs more than walking it (`flattenDoc`: 9.9 ms against 0.5 ms
  on a 4,000-word note). So docText, search folding and the vocabulary keep
  their TypeScript in the webview, and `parity.test.ts` holds them to the
  core's copies, which serve native callers. Performance comes from Rust
  working where the data already is — files and the database — not from
  sending documents to WASM.
- The core's Unicode classes are generated from JavaScript's own regexes
  (`scripts/gen-core-unicode.mjs`), because `char::is_whitespace` is not
  `\s` and `is_alphanumeric` is not `[\p{L}\p{N}]`. Rerun it after a Node
  upgrade that changes the Unicode version.
- Markdown's inline syntax is a scanner, not a regex, in both readers
  (`inlineMatches` in `src/editor/markdown`, `inline_at` in the core): the
  regex rescanned to the next `]` from every `[` and was quadratic.
  `inlineScanner.test.ts` keeps the regex as the oracle — change the syntax
  there and in both scanners together. An `_` inside a word is never italic.
- A Notion export is read natively (`notion_import.rs`, `NotionArchiveAdapter`):
  only a zip the open panel returned (`Grants::readable_picked`), the same
  ceilings as before, nested parts copied to `notion-import/` under app data
  (swept at launch), and pictures read one at a time as raw bytes when the
  import stores them. One export is open at a time; `SourceScan.release`
  (the dialog's reset) lets it go. The memory adapter keeps fflate for the
  browser shell and the tests.
- Markdown, HTML, Word and Anki exports use `notabene_core::export`. On
  desktop, `note_export.rs` reads the selected notes and assets, streams ZIP
  packages to a temporary file and commits them to a destination approved by
  `grants.rs`. The browser adapter uses WASM. HTML sends only LaTeX to the
  webview and gets MathML back from KaTeX. The native writer rejects a stale
  selection if a note changed while the save panel was open. PDF keeps its
  existing renderer. `src/lib/core/export.test.ts` checks golden output from
  the TypeScript exporters, including normalized Word parts from `docx` 9.
- Folder and Obsidian reading, the import plan (`sources/`), `.ics` read and
  write (`ics/`) and transcript stitching (`transcript.rs`) are core rules;
  their TypeScript files are thin wrappers that parse the result through Zod
  (`schema/sourceImport.ts`, `schema/calendar.ts`). `folder_import_notes`
  reads a vault in one call. `import/sources/oracle/` is the pre-1.8
  TypeScript, kept only as a test oracle — never import it from app code.
  Turning `.ics` wall-clock values into instants stays in TypeScript: the
  core has no zone database.
- PDF slide text comes from the document helper (`document_pdf_page_text`);
  pdf-inspector reads across columns, so its page order can differ from
  pdf.js on multi-column pages.
- Podcast WAV join and MP3 encode stay in the webview (owner, 1.8): every
  Rust MP3 encoder is copyleft or not LAME.
