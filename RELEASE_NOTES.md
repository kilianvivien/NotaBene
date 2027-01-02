# Release notes

## NotaBene 2.1.1 — 2 January 2027

- **Your own agent warns you once.** What to know before you start with
  Mistral Vibe, Codex or Antigravity now shows until the first time you start
  that agent, and not at every new conversation. If you already used one in
  2.1.0, you will see it one last time.
- **Plainer model descriptions.** Settings → General now says what each model
  for search by meaning reads and where your notes go, without ranking them.

The agent still asks before each change to your notes. When *Allow note
changes* is off, the panel still says that it can only read them.

No library schema change. If you are updating from 1.9 or earlier, make a
backup first (⌘⇧B) and read the 2.0.0 notes. NotaBene needs macOS 15 Sequoia
or newer. The app is ad-hoc signed and not notarized.

**Download** [NotaBene 2.1.1 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v2.1.1/NotaBene_2.1.1_aarch64.dmg).

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v2.1.0...v2.1.1)

## NotaBene 2.1.0 — 2 January 2027

Faster to open and to search, answers that point to the exact passage, and
your own agent in the AI panel.

- **Your own agent (experimental).** If you already use Mistral Vibe or
  Codex, choose it in Settings → Agent access and talk to it in the Agent
  panel, on your own account and without an API key. Through NotaBene
  it reads only what you put in scope, and asks before each change to your
  notes. You can undo a whole turn in one step, and come back to a chat
  later. NotaBene's own agent stays the default.
- **Claude in one switch.** Settings → Agent access connects Claude Code and
  the Claude app together, and disconnects them the same way.
- **Opens on your last note.** NotaBene loads the note you were writing
  before the lists around it, and autosaves do much less work.
- **Better search.** Search by meaning uses a newer Apple model, or one you
  choose in Settings → General: multilingual-e5-small, a 135 MB download
  that runs on your Mac, or Mistral Embed. When no note has every word,
  search shows those with most of them. When it finds nothing, it can
  suggest a spelling from your own notes.
- **Ask shows its passages.** Click a reference in an answer to open the
  note at the passage it names. Follow-up questions keep the subject of the
  one before. Every AI wait says what it is doing and has a *Stop*.
- **After the lecture.** Hosted transcription sends several parts at once
  and uses the words of your slides for names. The lecture review shows its
  findings as they arrive and keeps them if you stop.
- **It remembers what you refused.** Ignored links, notes marked *Not
  related* and skipped review points stop coming back. A word you keep
  correcting in transcripts is offered to the course's terms. Settings →
  General lists all of it and can forget it.
- **A lighter Agent.** NotaBene's agent sends the model only the tools a
  task needs, and an undo says what it put back.
- **Large libraries.** The graph opens faster, restoring a backup with many
  attachments is quicker, and exporting a PDF no longer freezes the window.
- **Fixed:** a WebP, GIF, SVG or BMP picture no longer stops a PDF export.
  Underscores inside words, as in `a_n`, survive imports and agents' edits.
  The date picker opens in front of its dialog.

**Good to know**

- Your own agent runs under your account and sends what it reads to its
  maker. It also keeps its own tools for files and commands, which the scope
  does not limit. Codex can read files on your Mac without asking, and
  NotaBene warns you before the first chat. Antigravity is listed too, built from Google's documentation, but
  nobody has tried it here yet.
- Mistral Embed is sent your notes as you change them, and your searches.
  Nothing is sent unless you choose it.
- With Apple's model, search by meaning still misses many rephrased
  questions, more often in French. Word search is not affected. Your notes
  are read again for the new model, so these matches come back gradually.
- External access is now set up for Claude only. Apps you connected in 2.0
  keep working until you connect Claude again or turn the access off.
- A reference shows where an answer comes from. It does not prove that the
  passage supports it.

You can also [try NotaBene in a browser](https://notabene-demo.vercel.app),
with a sample library that keeps nothing.

No library schema change. If you are updating from 1.9 or earlier, make a
backup first (⌘⇧B) and read the 2.0.0 notes. NotaBene needs macOS 15 Sequoia
or newer. The app is ad-hoc signed and not notarized.

**Download** [NotaBene 2.1.0 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v2.1.0/NotaBene_2.1.0_aarch64.dmg).

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v2.0.2...v2.1.0)

## NotaBene 2.0.2 — 30 December 2026

NotaBene now opens where you left it.

- **Window size and position are remembered.** Resize or move the window and
  it comes back the same way at the next launch, even after a crash or a
  force quit. If you quit in full screen, NotaBene reopens as a normal window
  at its earlier size. If the display it was on is no longer connected, the
  window moves back onto a visible screen.

Nothing is remembered yet the first time you open 2.0.2, so the window starts
at its usual size.

No library schema change. If you are updating from 1.9 or earlier, make a
backup first (⌘⇧B) and read the 2.0.0 notes. NotaBene needs macOS 15 Sequoia
or newer. The app is ad-hoc signed and not notarized.

**Download** [NotaBene 2.0.2 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v2.0.2/NotaBene_2.0.2_aarch64.dmg).

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v2.0.1...v2.0.2)

## NotaBene 2.0.1 — 21 December 2026

Mistral's hosted speech features now use its new Voxtral 3.1 models.

- **Transcription** uses Voxtral Mini Transcribe 3.1.
- **Live dictation** uses Voxtral Mini Transcribe Realtime 3.1.
- **Podcast voices** use Voxtral Mini TTS 3.1.

If you use Mistral for speech, there is nothing to set up: your key, voices
and settings stay as they are. Mistral offers the 3.1 models as a public
preview. If a request fails, NotaBene shows the error and does not switch to
another model. On-device transcription and local voices are unchanged.

No library schema change. If you are updating from 1.9 or earlier, make a
backup first (⌘⇧B) and read the 2.0.0 notes. NotaBene needs macOS 15 Sequoia
or newer. The app is ad-hoc signed and not notarized.

**Download** [NotaBene 2.0.1 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v2.0.1/NotaBene_2.0.1_aarch64.dmg).

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v2.0.0...v2.0.1)

## NotaBene 2.0.0 — 19 December 2026

A new look built for macOS, notes found by meaning, and an agent that can
work in the note you are typing in.

- **A Mac app that looks like one.** The sidebar floats over the window's
  own material. Toolbars are glass capsules, dialogs open as sheets, and
  menus and popovers share one surface. Dark mode uses a neutral graphite
  palette. When Reduce transparency is on in macOS, every glass surface
  becomes opaque. The note itself stays on plain paper.
- **Your toolbar, your way.** Settings → Appearance lets you choose which
  tools sit in the editor toolbar and which go in its overflow menu. You
  can restore the default at any time. Right-click a word for formatting,
  links, vocabulary, and AI correction or rewriting of the selection.
- **Record in one click.** Click the microphone to start recording
  immediately. Live dictation is in the menu beside it, so you no longer
  need a five-second hold. The lecture player fits on one row. Recording and dictation are also in the menu-bar icon,
  beside a quick note.
- **Search by meaning.** When on-device sentence embeddings are available,
  search, ⌘K and Ask also find notes that say the same thing in other
  words. These matches come after the word matches. Ask can cite the
  moment in a lecture transcript where something was said, and knows
  which slide was showing then.
- **A graph with more to say.** The graph has been redesigned with tinted
  course areas, names that no longer overlap, and distinct colours even
  when courses share one. Turn on *Close in meaning* (Filters) to draw
  lines between notes that discuss the same ideas without linking each
  other. The detail card lists those notes and lets you link them.
  A new course starts on the colour used least so far.
- **Agents that work alongside you.** An edit from the Agent or an MCP
  client merges into the open note around your typing. It never
  overwrites a paragraph you are changing, and your ⌘Z stops at the
  agent's change. Most MCP reads and writes now run in the app's native
  core, so they are faster and work while the window is hidden.
- **Choose a model from a list.** Settings shows each provider's models to
  pick from, so you no longer type a model name. Mistral adds Mistral 5
  Flash and Nano, and Gemini Helium offers reasoning levels.
- **Optional web search with Mistral.** In Ask's knowledge mode or the
  Agent, you can add a web search to a single request. Only your request
  is sent, and an Agent plan that uses the web always waits for your
  review. Web search is off by default.
- **Mistral Vibe** is now listed in Settings → Agent access, beside the
  other MCP clients.

**NotaBene 2.0 needs macOS 15 Sequoia or newer.** It is designed for
macOS 26 Tahoe.

**Before updating, make a backup (⌘⇧B).** Opening the library upgrades it
to schema 13. Earlier versions open it read-only and cannot restore a v13
backup. The new search index is rebuilt on this Mac and is never part of a
backup.

Close in meaning and meaning search need on-device sentence embeddings. On
a Mac without them, the graph and search say so and keep working by words.
Live text remains an opt-in preview. The app is ad-hoc signed and not
notarized.

**Download** [NotaBene 2.0.0 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v2.0.0/NotaBene_2.0.0_aarch64.dmg).

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.9.0...v2.0.0)

## NotaBene 1.9.0 — 13 December 2026

- **Search inside handouts and slides.** Use search or ⌘K to find text on
  a PDF page. Open a match to jump there. If the note is already open, the
  page appears beside it. Existing PDFs are indexed gradually on this Mac.
  Scanned pages need a text layer to appear in results.
- **Replay a lecture with its slides.** Open the slide pane with ⌥⌘Y and
  play a recording. Where a paragraph has both markers, the slide follows
  along. Turn a page yourself to pause following until the next play.
- **Subscribe to a school calendar.** In Import a calendar, use the private
  HTTPS link for deadlines, upcoming tasks or a course timetable. NotaBene
  checks on launch and when you refresh. Review changes before applying
  them. Unsubscribing leaves imported items in place.
- **Fewer unrelated suggestions.** Related notes can use on-device English
  and French sentence embeddings to filter weaker matches. No download or
  AI provider is required. Word matching still works without the model.
- **Work in long lists.** Use the arrow keys to navigate, or hold Shift
  to extend a selection. Saving keeps loaded pages. Exporting the current
  view includes matches beyond the first 200 notes.

**Before updating, make a backup (⌘⇧B).** Opening the library upgrades it
to schema 12. Earlier versions open it read-only and cannot restore a v12
backup. PDF indexes rebuild from attachments. Calendar subscriptions are
local to this Mac and must be added again after replacing the library.

Live text remains an opt-in preview. The app is ad-hoc signed and not
notarized.

**Download** [NotaBene 1.9.0 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.9.0/NotaBene_1.9.0_aarch64.dmg).

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.8.0...v1.9.0)

## NotaBene 1.8.0 — 11 December 2026

Faster, sturdier imports and exports, with the file work moved into Rust
underneath. Nothing about how you take notes changes.

- **Import a Markdown folder or Obsidian vault in one pass.** The Mac app
  reads and converts the whole folder natively instead of note by note,
  with progress you can stop. Notion exports are also read natively.
- **Faster exports.** Markdown, HTML, Word and Anki exports are written
  natively and saved straight to the place you choose. NotaBene refuses an
  export if a selected note changed while the save panel was open.
- **Sturdier calendars.** Importing and exporting `.ics` files and
  timetables now uses the same native reader. A calendar with an absurdly
  long duration or a weekly series running past the year 9999 is now
  skipped instead of stalling the import.
- **Slide text read in the document helper.** The lecture review reads a
  PDF's slide text in the same separate process that already converts
  documents, so a damaged file is contained there.
- Every parser that reads files from elsewhere (Markdown, calendars,
  folders, documents) was fuzzed before release.

**Before you update.** Make a backup (⌘⇧B). This release keeps the same
library format as 1.7.0.

**Verification.** The production web build, lint, 1,743 JavaScript tests,
43 Chromium tests, and 312 Rust workspace tests passed; the calendar,
folder import and transcript rules were checked against the previous
TypeScript output. The full-year macOS performance walkthrough, the
real-vault and Notion re-imports and the full desktop release QA remain
open.

**Download** [NotaBene 1.8.0 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.8.0/NotaBene_1.8.0_aarch64.dmg).

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.7.0...v1.8.0)

## NotaBene 1.7.0 — 7 December 2026

Keep a full year of notes, slides and recordings in one library.

- **Open your library where you left off.** NotaBene reopens the last note
  you were working on. The graph calculates its layout in the background
  for larger libraries.
- **Load attachments with less copying.** NotaBene reads images and lecture
  audio from disk as needed.
- **See backup and restore progress.** Watch a backup, archive check or
  restore as it runs, and stop it if you need to.
- **Use less space for lecture recordings.** Choose Compact quality for
  new lectures or compact existing recordings from Data & Storage. Existing
  transcripts stay linked to their recordings.
- **Check an interrupted recording before keeping it.** The recovery prompt
  warns when the Mac cannot decode the audio.
- Updated dependencies and made loading, empty and error states more
  consistent across the app.

**Before you update.** Make a backup (⌘⇧B). This release keeps the same
library format as 1.6.0.

**Verification.** The production web build, lint, 1,693 JavaScript tests,
43 Chromium tests, and 234 Rust workspace tests passed. The full-year macOS
performance walkthrough and force-quit recovery checks remain open.

**Download** [NotaBene 1.7.0 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.7.0/NotaBene_1.7.0_aarch64.dmg).

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.6.0...v1.7.0)

## NotaBene 1.6.0 — 30 November 2026

Bring annotated sources into your library, find the notes that go with them,
and keep larger libraries backed up.

- **Bring in PDF highlights from Preview or your iPad.** NotaBene reads
  existing highlights, underlines, strikeouts and comments when you attach a
  PDF. You can read them again from a newer copy. Edits and deletions you make
  in NotaBene are preserved.
- **Open large PDFs with less waiting.** The reader and slide pane can request
  the parts they need first. The reader and document converter also give
  clearer loading and error messages, with a retry or another-file option
  where appropriate.
- **Back up larger libraries with less memory.** The Mac app streams
  attachments from disk when backing up or restoring. It verifies each new
  archive before saving it in its final location. This release also fixes
  restores and imports that could fail when a note linked to a missing note
  or to a note imported later in the same batch.
- **Ask and Agent share one inspector tab.** Built-in Agent skills can file
  a lecture, prepare an exam, or tidy a course. Related notes are available
  to Agent and MCP with a reason for each match. MCP can also propose a
  lecture review for you to consider.
- **Quick actions in the macOS menu bar.** Create a note or task, start a
  lecture, control recording, or open Ask or Agent. With the menu-bar icon
  enabled, closing the window keeps reminders running. Quit to end the app.
- **Live text on your Mac during a recording.** This preview uses Apple's
  on-device speech recognition. It is off by default and requires macOS 26.
- Long-note editing does less work, and the inspector and sidebar fit more
  comfortably in narrow windows. Document conversion runs in a separate
  process so a parser failure can be reported without closing the app.

**Before you update.** Make a backup (⌘⇧B). NotaBene 1.6.0 upgrades your
library to schema 11. Keep your pre-upgrade backup if you need to go back.
Opening an upgraded library in 1.5.0 can lose annotation data because that
version can still write to it. Starting with 1.6.0, a library from a newer
version opens read-only.

The Apple silicon build runs on macOS 13 or newer. Copies of 1.4.9 or later
can update in the app. The app is ad-hoc signed and distributed without Apple
notarization. If Gatekeeper blocks it, open System Settings → Privacy &
Security and choose **Open Anyway**.

**Verification.** The production web build, lint, 1,668 JavaScript tests, 43
browser tests, and 224 Rust workspace tests passed. The Rust suite passed
serially. The dependency audits passed with seven informational RustSec
warnings. The native macOS interface and live microphone preview still
await manual verification.

**Download** [NotaBene 1.6.0 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.6.0/NotaBene_1.6.0_aarch64.dmg).

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.5.0...v1.6.0)

## NotaBene 1.5.0 — 29 November 2026

The lecture, end to end: before, during and after.

- **A timetable for each course.** Add sessions by hand, or import your
  school's calendar (File → Import a calendar…) and match its courses to
  yours. Import next week's file again and sessions are added, moved or
  removed; your lecture notes are never touched. Export it back to Calendar
  with ⌘⇧⌥Y.
- **The lecture note is ready when the lecture is.** A line at the top of the
  sidebar shows the lecture under way or about to start. Click it, or press
  ⇧⌥⌘L, to open today's note, created from your template the first time. Each
  course chooses whether recording starts, is offered, or never happens, and
  whether you get a notification (off by default).
- **Slides beside your note.** Press ⌥⌘Y to dock an attached PDF next to what
  you are writing, and ⌥⌘[ and ⌥⌘] to turn pages without leaving the text. Each
  paragraph remembers its slide: click the page number in the margin to go back.
- **Review your notes against the recording.** Once a lecture is transcribed,
  NotaBene compares it with your notes and proposes the points you missed, the
  moments the lecturer stressed and the work announced. Play each one, accept
  or skip it, and add what you accepted in one step, with one Undo. It never
  edits your own sentences. With Mistral it uses DeepSeek V4.1 Flash, unless
  you chose another model. It sends your notes, the transcript and the text of
  your slides to the provider you use, and only when you start it.
- **A wrap-up when you stop recording:** Review, Flashcards or Summary, one
  click away.
- **Related notes.** The inspector's Links tab lists notes about the same
  subject, across courses, and says why each is there. No AI and no connection
  needed.
- **Search for exactly what you mean:** `"an exact phrase"`, `-without` and
  `one OR other`.
- **Search in Settings,** and a Dictation section that explains the gesture.
- **A lighter Agent.** In tests on eight tasks, runs used about half the tokens
  on DeepSeek V4.1 Flash and Mistral Large 4. The Agent no longer looks up what
  it was already given, or re-reads a note to check its own change.
- **Safer with very large data.** Backups, agent requests and AI answers are
  checked for size before they are read.

**Before you update:** this version upgrades your library, and earlier versions
of NotaBene cannot open it afterwards. Make a backup first (⌘⇧B).

The Apple silicon build runs on macOS 13 or newer. On-device transcription
needs macOS 26.

**Download:** [NotaBene 1.5.0 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.5.0/NotaBene_1.5.0_aarch64.dmg).
Copies of 1.4.9 or later update themselves. The app is ad-hoc signed and not
notarized. If Gatekeeper blocks it, open System Settings → Privacy & Security
and choose **Open Anyway**.

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.12...v1.5.0)

## NotaBene 1.4.12 — 23 November 2026

- **Recreating an image as a drawing no longer stalls on reasoning models.**
  With Mistral Large 4 and other models that think before answering, a
  drawing could run for many minutes with no sign of progress and then fail.
  The model now has the time it needs as long as it is working, and the bar
  on the image counts the shapes as they arrive.
- **Faster, tidier drawings.** The model is asked to think briefly and to draw
  a dashed line, a double-headed arrow or a block arrow as one shape rather
  than dozens of pieces. On a photographed timeline slide, Mistral Large 4
  finished in about three minutes instead of four, with every label kept and
  half as many shapes to edit.
- **Your reasoning choice applies to drawings.** Settings → Agent → *How hard
  the agent thinks* now also sets how long Image to drawing thinks, on models
  that let NotaBene choose.
- **A slow answer is not sent three times.** When a provider takes too long,
  NotaBene now reports it once instead of silently asking again, and a reply
  that was already arriving is never started over.
- **Quicker small edits with Mistral Large 4.** Light corrections, paragraph
  proofreading, definitions and questions about the open note ask Large 4 for
  its lightest reasoning.
- **Provider test names the model.** **Test** in AI settings now checks a model
  you actually use with that provider, and says which one answered.
- Accented text arriving in a stream could lose a character when it fell
  across two network packets. It no longer does.

No library schema change. The Apple silicon build runs on macOS 13 or newer.

**Download:** [NotaBene 1.4.12 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.12/NotaBene_1.4.12_aarch64.dmg).
Copies of 1.4.9 or later update themselves. The app is ad-hoc signed and not
notarized. If Gatekeeper blocks it, open System Settings → Privacy & Security
and choose **Open Anyway**.

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.11...v1.4.12)

## NotaBene 1.4.11 — 13 November 2026

- **Round window buttons in Light mode on a Dark Mac.** With NotaBene set to
  Light while macOS is in Dark mode, the close, minimise and zoom buttons were
  drawn in their dark-mode style, whose pale rims disappear against the light
  title bar and made them look squashed. The window now follows the theme you
  chose in Settings, and still follows macOS when the theme is System.

No library schema change. The Apple silicon build runs on macOS 13 or newer.

**Download:** [NotaBene 1.4.11 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.11/NotaBene_1.4.11_aarch64.dmg).
Copies of 1.4.9 or later update themselves. The app is ad-hoc signed and not
notarized. If Gatekeeper blocks it, open System Settings → Privacy & Security
and choose **Open Anyway**.

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.10...v1.4.11)

## NotaBene 1.4.10 — 7 November 2026

- **Recreate an image as a drawing without leaving your notes.** Choosing
  **Recreate as editable drawing…** (right-click an image, ⌥⇧⌘P, or the new
  button on a selected image's toolbar) no longer opens a dialog. The image
  shows the work in progress — a line reading it top to bottom, the model it
  went to, and Cancel — and you keep typing anywhere in the note meanwhile.
  Several images can be redrawn at once, and other AI features stay
  available.
- **The drawing lands by itself.** When the model is done, the editable
  Excalidraw drawing appears directly below its image, even if you have
  written above it, captioned it or resized it since. It is a single undo
  step of its own: ⌘Z removes it without touching what you typed.
- **Keep the drawing, the image, or both.** A small bar under the image
  offers **Remove image** (the drawing takes its place), **Keep both**, or
  discarding the drawing. Every choice can be undone. Details the model was
  unsure of are flagged there to check.
- **Leave the note mid-request.** The drawing is still added to the right
  note, without pulling you back to it; return before it finishes and the
  image shows its progress again. Deleting the image while it is being
  redrawn cancels the request. A failure stays on the image with
  **Try again**.

No library schema change. The Apple silicon build runs on macOS 13 or newer.

**Download:** [NotaBene 1.4.10 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.10/NotaBene_1.4.10_aarch64.dmg).
Copies of 1.4.9 update themselves. The app is ad-hoc signed and not
notarized. If Gatekeeper blocks it, open System Settings → Privacy & Security
and choose **Open Anyway**.

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.9...v1.4.10)

## NotaBene 1.4.9 — 7 November 2026

- **NotaBene now updates itself.** It looks for a new release on GitHub
  shortly after launch and every few hours (Settings → General → Check for
  updates, or NotaBene → Check for Updates… at any time). A new version shows
  up as a small item in the status bar: install it while you keep working,
  then restart when it suits you — the open note is saved first. Each
  download is checked against NotaBene's update signature before anything is
  replaced, and a version can be skipped.
- **Install this one by hand.** Copies of 1.4.8 and earlier cannot update
  themselves, so download 1.4.9 once; later versions arrive on their own.
- **Albert API as an AI provider.** Connect Albert, the French public
  service's AI platform, in Settings → AI Providers with your own key. Its
  chat models work across every AI feature, including the Agent with native
  tool calls. `openweight-medium` is the default model and
  `openweight-large` is suggested for the Agent.
- **Transcribe with Albert API.** Albert's Whisper Large v3 is a new opt-in
  engine in Settings → Recording → Transcription, using the same Albert key.
  Audio is sent only when you start a transcription, in five-minute windows
  under Albert's 20 MB limit. NotaBene does not pass a language to Albert,
  because Albert would translate rather than transcribe; mixed-language
  lectures keep their own words. Course vocabulary is sent as hints.
- **Mistral no longer refuses precise requests.** On models whose defaults
  use nucleus sampling, Mistral rejected requests made at temperature zero,
  such as corrections and other structured edits. NotaBene now sends
  `top_p: 1` with them, as Mistral requires.

No library schema change. The Apple silicon build runs on macOS 13 or newer.

**Download:** [NotaBene 1.4.9 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.9/NotaBene_1.4.9_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**.

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.8...v1.4.9)

## NotaBene 1.4.8 — 4 November 2026

- **No false conflict warnings after organizing a note.** Adding or removing
  tags, pinning, archiving, or moving an open note no longer makes the next
  autosave report that another writer changed it. The editor stays in step
  with changes made in the same app.
- **Keep typing while changes save.** Autosave and note commands now run in
  order for each note. Text and title edits made during a tag change are
  preserved; genuine overlapping content edits still offer conflict resolution.
- **Dependency maintenance.** Vitest 4.1.12 includes the mocker security
  backport, Vite 8.3.5 fixes build and development behavior, and Tokio 1.54.1
  includes the AsyncFd safety fix. The Tauri updater is now 2.14.1 on both
  sides, moving its Windows-only ZIP dependency to 9.3.0. The Rust lockfile
  also replaces a yanked async-executor release.

No library schema change. The Apple silicon build runs on macOS 13 or newer.
On-device transcription requires macOS 26 or newer; Apple Intelligence as an
AI provider requires macOS 27.

**Verification:** Typecheck, lint, 1,312 JavaScript tests (20 skipped),
163 Rust tests (9 ignored), and the complete web and Tauri production builds
passed. The DMG was rebuilt with these changes. Its integrity, packaged
1.4.8 version, ARM64 architecture, macOS 13 minimum and ad-hoc signature were
verified; its app executable matches the build bundle. The application code
is from `8aa4f0a`; the release tag also includes the README and these notes.
Browser tests passed all 28 cases in a full serial rerun. The first run
passed 27/28: one graph-AI setup assertion failed, then passed three targeted
repeats and the full rerun. That initial intermittency remains recorded.

**Verification limits:** Tauri UI behavior and hosted AI features were not
manually requalified. Dependency audits still report Zod 3, Mermaid's older
transitive KaTeX, development-only minimatch, and anydoc's ZIP 8.6.0. The
remaining RustSec ZIP finding concerns filesystem extraction, which anydoc
and NotaBene do not call. These require separate upstream or compatibility
work; this release does not claim a clean dependency audit.

**Download:** [NotaBene 1.4.8 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.8/NotaBene_1.4.8_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `ea7aa7acc6d475f5687108ded7831ea91c6dd8d4baa2741fffa9f0a2a11f64e9`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.7...v1.4.8)

## NotaBene 1.4.6 — 29 October 2026

- **Turn a note image into an editable drawing.** Right-click an inline image
  and choose **Recreate as editable drawing…**. A vision-capable LLM reconstructs
  its graphic as native Excalidraw shapes and text, preserving its layout,
  labels and colours. Preview the result, then insert it below the original or
  replace the image. Choose a vision-capable model under **AI settings → Image
  to drawing**, using your existing provider and key.
- **Convert directly from the note.** The image is read from NotaBene's internal
  asset store; no original file or re-upload is needed. Editor defaults,
  caption changes, resizing and moving the image no longer trigger a false
  “source image changed” error. Insertion follows the original image and keeps
  other note edits.
- **The Agent can reconstruct images too.** The Agent and external MCP clients
  can use the same vision-to-Excalidraw workflow. Inline images are identified
  separately from document attachments, avoiding the failed attachment reads
  that previously prevented conversion. Scope checks, version checks, token
  budgets and whole-run undo apply. Unreadable-label warnings reach the Agent
  as well as the preview.

No library schema change. The Apple silicon build runs on macOS 13 or newer.
On-device transcription requires macOS 26 or newer; Apple Intelligence as an
AI provider requires macOS 27.

**Verification:** Typecheck, lint and 1,299 unit tests passed (20 skipped).
The owner's existing DMG was verified for integrity, packaged 1.4.6 version,
ARM64 architecture, macOS 13 minimum and valid ad-hoc signature. Its packaged
app matches the build bundle. This release uses that build from `d941a2c`,
without rebuilding it.

**Verification limits:** Live vision-model reconstruction quality and the Tauri
interaction have not been manually qualified. Reconstructions can be approximate;
check labels and layout before replacing an image. Browser end-to-end tests and
dependency audits were not rerun for this publication. The broader desktop and
dependency limitations recorded in [1.4.5](https://github.com/kilianvivien/NotaBene/releases/tag/v1.4.5)
remain unqualified; this release does not claim to resolve them.

**Download:** [NotaBene 1.4.6 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.6/NotaBene_1.4.6_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `94c9a39f1fa49eda27c9a6ac27faa12095ed67836ac419fe466fc55a259e7063`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.5...v1.4.6)

## NotaBene 1.4.5 — 28 October 2026

- **A more reliable Agent.** Mistral agent requests now use the Responses
  API, with DeepSeek V4.1 Flash as the default agent model. Better tool
  arguments, clearer validation, checks against changes that do nothing,
  retries for truncated answers, and guards against repeated calls help
  tasks finish without exhausting their allowance. Other AI features keep
  their model choices. GLM 5.3 Flash and DeepSeek V4.1 Flash are now available
  in Mistral's model picker.
- **Fewer stops for small tasks.** Small tasks run as soon as they are
  planned. Larger tasks, merging and Trash still wait for plan review;
  Settings → Agent access can require review for every new task. Follow-ups
  such as “ok” continue directly with the previous task's context, scope and
  allowance. Large bulk changes still wait for approval, and each run remains
  undoable.
- **Reasoning and progress controls.** Choose Automatic, Light or Thorough
  reasoning in Settings → Agent access for supported models. A budget meter
  shows how much of a run's allowance has been used. Complex plans get more
  room; **Keep going** continues a task stopped at a limit with a fresh
  allowance. Errors are shown once, with clearer explanations when a plan
  needs review.
- **Markdown callouts from other apps and models.** Imports and agent-written
  notes recognize callouts such as `[!SUMMARY]`, `[!TIP]` and `[!WARNING]`,
  including marker-line text and collapsible boxes. Agent note writes return
  compact receipts, so long notes no longer hide the confirmation of an edit
  and prompt repeated rewrites.
- **DOMPurify security update.** The diagram renderer's sanitizer moves to
  3.4.17, clearing the three DOMPurify advisories reported in 1.4.4.

No library schema change. The Apple silicon build runs on macOS 13 or newer.
On-device transcription requires macOS 26 or newer; Apple Intelligence as an
AI provider requires macOS 27.

**Verification:** Typecheck, lint and 1,259 unit tests passed (20 skipped).
The owner's existing DMG was verified for integrity, packaged 1.4.5 version,
ARM64 architecture, macOS 13 minimum and valid ad-hoc signature. Its packaged
app matches the build bundle. This release uses that build, created after
`9d3e6b6`, without rebuilding it.

The implementation's recorded live evaluations cover four models hosted by
Mistral. The final 17-case corpus passed on DeepSeek V4.1 Flash, Mistral
Large 4 and GLM 5.3; GLM 5.3 Flash passed 82%. These are synthetic tasks,
not a guarantee for every library. Live evaluations were not rerun during
publication.

**Known issues and verification limits:**

- **Desktop checks:** native menus and clipboard, graph gestures, recording
  recovery and microphone levels, live dictation/transcription, file panels,
  backups and restore remain to be confirmed in the macOS app. The previously
  reported duplicated autocomplete suffix and quiet start of some built-in
  microphone recordings are still unconfirmed.
- **Broader qualification:** real-world Obsidian/Notion imports and calendar
  round trips, OCR and export fidelity, crash recovery, performance budgets,
  external-client MCP cold start, Apple model sleep/wake and other live AI
  providers were not qualified for this release. Browser end-to-end tests
  were not rerun during publication.
- **npm dependencies:** the audit reports four findings: Zod 3 (high,
  oversized-collection memory exhaustion; reachability remains unassessed),
  transitive KaTeX (low), and two development-only Vitest findings (moderate).
- **Rust dependencies:** `cargo audit` reports no vulnerabilities after the
  three ZIP extraction exclusions documented in `src-tauri/.cargo/audit.toml`
  (in-memory archive reads or Windows-only code). Seven unmaintained or
  unsound dependency warnings remain, including Tokio's `AsyncFd`
  constructors; the existing assessment records no NotaBene calls to those
  constructors.

**Download:** [NotaBene 1.4.5 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.5/NotaBene_1.4.5_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `17a24913d5b1403841de9d05de3962b341386c4ca252a1663bfbc54679d8921a`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.4...v1.4.5)

## NotaBene 1.4.4 — 25 October 2026

- **No more empty folder in Downloads.** Exporting a note, or opening a
  backup, used to create an empty "NotaBene exports" folder in your Downloads
  every time. It is now created only when something is actually exported
  there, by an AI agent connected over MCP. You can delete the folder already
  there.
- **Security updates for encrypted connections.** The TLS libraries behind AI
  requests, saved web pages, live dictation and update checks move to
  versions that fix the six advisories reported in 1.4.3.

No library schema change. The Apple silicon build runs on macOS 13 or newer.
On-device transcription requires macOS 26 or newer; Apple Intelligence as an
AI provider requires macOS 27.

**Verification:** Typecheck, lint and 1,210 unit tests passed (18 skipped).
`cargo check` and 163 Rust unit tests passed (9 ignored), including a new
test that checking a file's permissions never creates a folder. The DMG was
built fresh from `fd10b58` and verified for integrity, packaged 1.4.4
version, ARM64 architecture, macOS 13 minimum and ad-hoc signature. Its
packaged app matches the build bundle.

**Known issues and verification limits:**

- **Not yet checked in the macOS app:** the Downloads fix, live-provider
  generation and Tauri-shell interaction.
- **Still to be confirmed:** the duplicated autocomplete suffix and the quiet
  start of some built-in microphone recordings.
- **Rust dependencies:** `cargo audit` reports no vulnerabilities. The three
  `zip` extraction advisories are assessed as not reachable: the document
  importer only reads archives in memory and never extracts them to disk, and
  the other copy is Windows-only. The reasoning is recorded in
  `src-tauri/.cargo/audit.toml`. Seven unmaintained or unsound warnings
  remain, none of them in code NotaBene calls.
- **npm dependencies** (`pnpm audit` reports seven findings):
  - **DOMPurify 3.4.16**, pulled in by the diagram renderer: three advisories
    (critical, high, low). Each needs a sanitizer option (`SAFE_FOR_TEMPLATES`,
    `IN_PLACE`, or an XHTML parser type) that the renderer does not set, so
    they are assessed as not reachable.
  - **Zod 3** (high): memory exhaustion while validating oversized
    collections. Not assessed in this release. The fix requires migrating to
    Zod 4.
  - **KaTeX** (low), transitive.
  - **Vitest** (two moderate): development only, not in the app.

**Download:** [NotaBene 1.4.4 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.4/NotaBene_1.4.4_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `7794d0786b360fa5479a67928863f0c610c2fe689a8f5bb5c7871615ddd34605`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.3...v1.4.4)

## NotaBene 1.4.3 — 21 October 2026

- **More room for AI answers.** AI modes now allow at least 8,192 output
  tokens; diagrams and mind maps allow 16,384 so reasoning models can finish
  the visualization plan. Larger existing allowances are retained.
- **Controlled visualization reasoning.** Supported Mistral models use their
  lowest supported reasoning level for visualization, as link suggestions
  already do. Small local context windows still constrain the allowance.

No library schema change. The Apple silicon build runs on macOS 13 or newer.
On-device transcription requires macOS 26 or newer; Apple Intelligence as an
AI provider requires macOS 27.

**Verification:** Typecheck, lint and 1,210 unit tests passed (18 skipped).
The production web build passed. The owner's existing DMG was verified for
integrity, packaged 1.4.3 version, ARM64 architecture and ad-hoc signature;
its packaged app matches the build bundle. This release uses that build
without rebuilding it.

**Known issues and verification limits:** Live-provider generation and
Tauri-shell interaction remain to be confirmed. Dependency audits report two
npm advisories (`braces` and transitive KaTeX), plus 12 Rust vulnerability
findings affecting `rustls`, `rustls-webpki`, `webpki-root-certs` and two
versions of `zip`, including critical ZIP extraction advisories. These are
dependency audit findings; runtime reachability has not been assessed in this
release. Six Rust dependency warnings also remain.

**Download:** [NotaBene 1.4.3 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.3/NotaBene_1.4.3_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `8621c22e6f98c5fbd6ca647b1cb6e9537488c62a11912d320c53d7a597d7fa1d`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.2...v1.4.3)

## NotaBene 1.4.2 — 20 October 2026

- **Speech straight into your note.** Hold the microphone button for five
  seconds to start live dictation with Voxtral 3. A visible countdown explains
  what will happen; the active control shows elapsed time and microphone
  level. Click the microphone again to stop and finish inserting the last
  words. Text goes at the caret without creating an audio attachment. A normal
  click keeps the existing audio-recording behaviour. The same action is
  available from View → Start/stop live dictation (⇧⌥⌘S).
- **Voxtral 3 for hosted audio.** Mistral transcription now uses
  `voxtral-mini-transcribe-3-0`, speech uses `voxtral-mini-tts-3-0`, and live
  dictation uses `voxtral-mini-transcribe-realtime-3-0`. Hosted mode no longer
  uses the old Voxtral models. Voice discovery reads Mistral's new catalog,
  and transcription preserves overlapping speech and short segments while
  removing duplicates at chunk boundaries.
- **Updated Gemini speech.** Gemini API voices now use
  `gemini-3.8-flash-lite-tts`, replacing Gemini 3.1 Flash TTS Preview. Read-aloud
  sends the text verbatim, and returned audio is checked before playback.
  Existing voice choices and the main Gemini API key are retained.
- **Local voices stay the same.** macOS system voices, Kokoro and on-device
  Voxtral keep their existing models and behaviour.

Live dictation requires a Mistral API key configured in Settings → AI
Providers and streams microphone audio to Mistral while active. It uses the
microphone and level settings from Settings → Recording. Stopping dictation
or leaving the note finishes the current session; text already inserted stays
in the note with normal autosave and undo.

No library schema change. The Apple silicon build runs on macOS 13 or newer.
On-device transcription requires macOS 26 or newer; Apple Intelligence as an
AI provider requires macOS 27.

**Verification:** Typecheck, lint and 1,206 unit tests passed (18 skipped).
The production web build, Rust check and two native dictation tests passed,
including a local WebSocket protocol test. Browser checks with simulated
audio and provider responses covered normal recording, the five-second hold,
text insertion and stopping. The owner's existing DMG was verified for
integrity, packaged version, ARM64 architecture and ad-hoc signature; its
packaged app matches the build bundle.

**Known issues and verification limits:** Real microphone capture, live
Mistral/Gemini responses and Tauri-shell interaction remain to be confirmed
in the desktop build. The previously reported duplicated autocomplete suffix
and quieter start of some built-in microphone recordings still need
confirmation.

**Download:** [NotaBene 1.4.2 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.2/NotaBene_1.4.2_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `bcae9570676358f07dfd3becdf3ef42ed4765489bf184db257a1d9048d85af2c`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.1...v1.4.2)

## NotaBene 1.4.1 — 12 October 2026

- **Graph settings.** Settings → Graph remembers whether the graph opens with
  unlinked mentions or only connected notes. Tune AI suggestions by choosing
  how many notes to consider, how much text to read from each, how many links
  to propose and the output allowance. The graph's Settings button opens this
  pane directly; Reset restores the defaults.
- **More reliable AI link suggestions.** Requests now specify the response
  structure and already-linked pairs, with clearer note positions and more
  room for the answer. Reasoning settings keep supported Mistral models,
  including GLM 5.3, from spending the whole allowance before answering.
  Incomplete responses report an output-limit error with recovery guidance.
  The default output allowance is now 16,384 tokens; provider limits still
  apply. Suggestions remain proposals until you accept them.
- **Suggestions for the graph you are looking at.** Requests follow the
  current filters, include title-only notes and stay available after links
  have been made. Cancel a request or ask for fresh suggestions, see why
  suggestions were filtered out, and retry a failed graph read. Filtering no
  longer leaves stale hover targets; cancelling a quick summary restores its
  run button.
- **Dialogs above the graph.** Settings and other shared dialogs now open
  above the graph. Escape and Tab go to the uppermost dialog, so closing one
  no longer closes the graph underneath it.

No library schema change. Existing settings receive the new graph defaults.
The Apple silicon build runs on macOS 13 or newer. On-device transcription
requires macOS 26 or newer; Apple Intelligence as an AI provider requires
macOS 27. The graph and mention detection work offline; AI features use the
provider you configure.

**Verification:** Typecheck, lint and 1,175 unit tests passed (18 skipped).
The implementation's 14 graph browser regression tests passed, and a live
GLM 5.3 smoke test with synthetic notes returned complete, validated answers.
The existing DMG's integrity, packaged version, ARM64 executable and ad-hoc
signature were verified before publication.

**Known issues and verification limits:** The previously reported duplicated
autocomplete suffix and quieter start of some built-in microphone recordings
still need confirmation in the macOS app. Graph trackpad gestures, native
integration, large-library mention performance and behaviour with real
libraries and other live AI providers remain to be confirmed in the desktop
build.

**Download:** [NotaBene 1.4.1 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.1/NotaBene_1.4.1_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `5b6cb920b1611bfcf95fb22a87c5caa532c5e2728b0cc2f7cfeb3b7c9e86f6f9`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.4.0...v1.4.1)

## NotaBene 1.4.0 — 12 October 2026

- **Graph view.** See the whole library as a map: every note is a dot coloured
  by its course, every link between two notes a line. Open it from
  View → Graph (⌥⇧⌘G) or the title bar. Drag to move, pinch to zoom, and
  filter by course, tag or last edit. Click a note to see where it lives, how
  it begins and everything it links to; double-click it, or press Return, to
  open it. The find field reaches any note from the keyboard.
- **Unlinked mentions.** When a note names another by its title without
  linking to it, the inspector's Links tab now lists it under *Unlinked
  mentions*, with a **Link** button that turns the mention into a link — an
  ordinary edit, kept in the note's versions. In the graph, **Mentions** draws
  them as dashed lines, and a note's card offers the same **Link**.
- **A graph that reads before you have linked anything.** Courses are drawn
  as named, tinted areas, a longer note is a bigger dot, and every note in a
  small library carries its name. When nothing is linked yet, the graph says
  so, tells you how many notes already name another, and — with an AI
  provider — offers **Suggest links**: each suggestion comes with its
  reason, and nothing is written until you accept it.
- **AI in the graph (optional).** With an AI provider set up, a note's card
  offers **Synthesise** and **Ask** over the note and everything linked to
  it, and the mention count offers **Link them with the agent…**, which
  writes the task for the agent and leaves the plan for you to review. Ask
  gains a scope of its own for this, *This note and its links*, also
  available from the Ask panel. A note's card also offers a **Quick summary**,
  shown there and saved nowhere. Without a provider none of this appears.
- **Two new agent tools.** The in-app agent and MCP clients can find unlinked
  mentions and link them in bulk (`find_mentions`, `link_mentions`).
- **Updated foundations.** Vite 8, Tauri 2.12.3 with its dialog, file,
  notification, opener and updater plugins, docx 9.10, and the in-range Rust
  dependencies.

No library schema change. The Apple silicon build runs on macOS 13 or newer.
On-device transcription requires macOS 26 or newer; Apple Intelligence as an
AI provider requires macOS 27. The graph and mention detection work offline;
AI features use the provider you configure.

**Known issues and verification limits:** The previously reported duplicated
autocomplete suffix and quieter start of some built-in microphone recordings
still need confirmation in the macOS app. Graph trackpad gestures and native
menu integration, large-library mention performance, and the new graph AI
features with live providers remain to be confirmed in the desktop build.

**Download:** [NotaBene 1.4.0 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.4.0/NotaBene_1.4.0_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `5ef3d5a2418d2159b5db090c89d42a32d6d76ba2bf079689a911ab255ee75416`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.3.9...v1.4.0)

## NotaBene 1.3.9 — 10 October 2026

- **Security updates.** DOMPurify and KaTeX, which sanitise and render diagrams
  and maths, move to versions that fix reported sanitisation and trust-setting
  issues. The TLS and HTTP libraries behind AI requests and saved web pages are
  updated as well.
- **Updated foundations.** The app now builds on Tauri 2.12, React 19.3,
  pdf.js 6.4 and TipTap 3.31.4. No feature changes.

No library schema change. The Apple silicon build runs on macOS 13 or newer.
On-device transcription requires macOS 26 or newer; Apple Intelligence as an
AI provider requires macOS 27.

**Known issues:** The previously reported duplicated autocomplete suffix and
quieter start of some built-in microphone recordings still need confirmation
in the macOS app.

**Download:** [NotaBene 1.3.9 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.3.9/NotaBene_1.3.9_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `9a8785764bc65a746269c910fa56d0bd5affb0006f9a6bd2957d9acabe17b469`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.3.8...v1.3.9)

## NotaBene 1.3.8 — 6 October 2026

- **Mistral Large 4 preview.** The Mistral AI model picker now offers
  `mistral-large-4` and `mistral-large-4-0`, using the existing Mistral API key
  and support for structured outputs and agent function calling.

No library schema change. The Apple silicon build runs on macOS 13 or newer.
On-device transcription requires macOS 26 or newer; Apple Intelligence as an
AI provider requires macOS 27.

**Known issues:** The previously reported duplicated autocomplete suffix and
quieter start of some built-in microphone recordings still need confirmation
in the macOS app. Live-provider visualization quality and the new Mistral
preview model remain to be confirmed with a real API key.

**Download:** [NotaBene 1.3.8 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.3.8/NotaBene_1.3.8_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `7731b4d9f072d67b2e68086fdaafe6cf66aa2221684e832dcfd7933cf5ad76b5`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.3.7...v1.3.8)

## NotaBene 1.3.7 — 30 September 2026

- **Mind maps with a focus.** Visualize selects and groups the essential ideas
  into a shallow tree instead of cataloguing every concept. Generated maps
  have at most five main branches, two levels and 18 nodes; useful qualifications
  stay in node glosses. Existing and manually edited maps retain their freedom.
- **Diagrams that explain.** Steps, conditions, alternative outcomes, converging
  dependencies and feedback loops can stay in the picture. Relationships carry
  informative labels; simple notes still produce simple diagrams.
- **Visible editorial choices.** The preview shows the learning question and
  takeaway, with an expandable explanation of the structure and what was left
  out. The model supplies one structured plan; NotaBene builds the tree or
  Mermaid locally, reducing syntax work for smaller models. Existing pictures
  are excluded from the source sent for regeneration.
- **Complete explanations and safer retries.** Longer mind-map glosses appear
  in a readable key below the tree, including in exports. An empty diagram
  plan now triggers validation and the repair path instead of crashing.

No library schema change. Both outputs remain editable and export as before.
The Apple silicon build runs on macOS 13 or newer. On-device transcription
requires macOS 26 or newer; Apple Intelligence as an AI provider requires
macOS 27.

**Known issues:** The previously reported duplicated autocomplete suffix and
the quieter start of some built-in microphone recordings still need
confirmation in the macOS app. Live-provider visualization quality and Tauri
visual checks remain to be confirmed.

**Download:** [NotaBene 1.3.7 for Apple silicon](https://github.com/kilianvivien/NotaBene/releases/download/v1.3.7/NotaBene_1.3.7_aarch64.dmg).
The app is ad-hoc signed and not notarized. If Gatekeeper blocks it, open
System Settings → Privacy & Security and choose **Open Anyway**. Automatic
updates are not available.

SHA-256: `7a042977d6d94c160917a8e85a5ae61d61141c689dd04cb62282c2eb63121895`

[Full changelog](https://github.com/kilianvivien/NotaBene/compare/v1.3.6...v1.3.7)

## NotaBene 1.3.6 — 29 September 2026

- **Edit where you write.** Right-click in a note for clipboard actions,
  plain-text paste, formatting, links, Define and course vocabulary tools.
  Right-clicking a word selects it; right-clicking inside a selection keeps it. The menu
  supports keyboard navigation and typing to select an action. Shift-right-click
  opens the native macOS menu for spelling and system services.
- **AI for a selected passage.** Correct selection and Rewrite selection
  work on the selected prose only. A proposal is generated when the dialog
  opens; compare it with the original, try again, or apply it. Results are
  refused if the note or selection has changed, and applied edits keep version
  history and undo. Selections are limited to 4,000 characters; replacements
  use plain text and may simplify inline formatting.
- **Simpler dialog controls.** Dialogs, Settings, Help and the reopened
  welcome tour now close with a × in the title area. Primary actions stay in
  the footer, without a duplicate Close or Cancel button.
- **One key per AI provider.** Gemini text-to-speech uses your main Gemini
  API key, and hosted Voxtral text-to-speech uses your main Mistral API key.
  Speech settings links to AI Providers instead of asking you to enter keys
  again, matching transcription.
- **A single autocomplete preview.** WebKit's native inline predictions are
  disabled in the note editor so NotaBene's course-vocabulary completion can
  show its own suggestion.

No library schema change. The Apple silicon build runs on macOS 13 or newer.
On-device transcription still requires macOS 26 or newer; Apple Intelligence
as an AI provider requires macOS 27.

**Known issues:** The previously reported duplicated autocomplete suffix still
needs confirmation in the macOS app. The built-in microphone can also start a
recording more quietly than it continues; the five-second warm-up introduced
in 1.3.5 remains in place, but its effect on that microphone is not yet confirmed.

## NotaBene 1.3.5

- **Transcribe a lecture.** The lecture player has a Transcribe button
  (⇧⌥⌘R). By default the text lands at the end of the note, under a
  _Transcript_ heading, or as a new note beside it — and every paragraph plays
  the recording from where it was said. Words the recognition was unsure of
  are highlighted for review. It works on any audio attachment, including a
  recording made on a phone and dropped in.
- **On this Mac, by default.** Transcription uses macOS's own speech
  recognition (macOS 26 or later): nothing is uploaded, and French or English
  is recognised automatically. Settings → Recording installs each language's
  model and can send the course's vocabulary along, so its terms are spelled
  its way.
- **Or Mistral, if you choose it.** With a Mistral key, Settings → Recording
  can switch to Mistral's transcription. The player says so every time, and
  the recording is billed to your key. It is never used as a fallback.
- **A microphone warm-up.** Recording now opens the microphone before a
  five-second countdown. The countdown is not saved; note anchors start when
  the recording does. NotaBene also asks the microphone to leave automatic
  gain and echo cancellation off, then applies its own level control.

The app still runs on macOS 13 or newer, but on-device transcription requires
macOS 26 or newer. On older systems, Mistral transcription requires a key and
uploads the audio to Mistral. This release does not change the library schema.

**Known issue:** On the built-in Mac microphone, the start of a recording has
sometimes been quieter than the rest. The countdown is intended to let the
input settle, but its effect on that microphone has not yet been confirmed.

## NotaBene 1.3.0

- **Record the lecture while you type.** Start or Stop Recording (⌥⌘R) records a
  lecture in the note you are writing. Every paragraph or heading you start during it
  remembers the moment, and a quiet marker in the margin plays the lecture
  from two seconds before. A docked player (⌥⌘/ to play, ⌥⌘, and ⌥⌘. to
  skip), a level meter in the title bar and an indicator in the status bar
  keep it in view. Nothing leaves your Mac, and a recording interrupted by
  a crash or a quit is offered back at the next launch.
- **Recording settings.** Settings → Recording chooses the microphone, sets
  its gain with a level test that listens without recording, and turns the
  automatic level and noise reduction on or off. Recordings are louder by
  default, so a lecturer at the front of the room comes through.
- **Save any attachment.** Every attachment, and the lecture player, can
  save the original to a file of your choosing.
- **Lighter images.** Pasted, dropped and imported images are resized and
  re-encoded as they enter a note — photos become WebP, screenshots stay
  sharp PNG — and lose their location data on the way. Settings → Data &
  Storage chooses Balanced, Smaller, or leaving them as they are.
  Attachments keep their original bytes.
- **The agent can do more.** It can now read an attached paper and its PDF
  highlights, look through a note's history, and run NotaBene's own study
  features — flashcards, synthesis, Visualize and Define. What those cost
  counts against the run's limit, and a step that would not fit is refused
  before the model is paid. The same tools are available over MCP.
- **Review bulk changes before they happen.** When the agent moves, tags,
  archives or trashes more than ten notes, the changes wait in the panel as
  one list with Apply and Cancel. Applying skips any note you changed in the
  meantime and says so, and the whole run can still be undone.
- **Longer agent tasks.** Near the model's input limit the agent condenses
  what it has done so far and carries on instead of failing. Each step now
  has a two-minute limit, the panel shows when the agent is checking its
  result, and an approved plan folds down to the task and one line per step.
- **A link, even when a page won't open.** Saving a web page that blocks
  automated readers (such as Légifrance) now keeps the address as a
  link-only attachment and explains why; Fetch again can still turn it into
  a snapshot later.
- **Security hardening.** API keys no longer pass through a command line
  where other processes could read them. Every open and save panel now
  comes from the native side, and NotaBene reads and writes only the files
  and folders you picked. AI requests go only to the built-in providers,
  your own machine, or an address you allowed in a dialog. HTML export can
  no longer carry script from a drawing or mind map, and saving a web page
  is protected against DNS rebinding and oversized responses.
- **Fixes.** Word completion no longer occasionally types letters into its
  own suggestion, and the note list no longer shows only five notes after
  opening on an empty view.

## NotaBene 1.2.0

- **Bring your library.** File → Import notes from another app… (⇧⌥⌘O)
  imports an Obsidian vault, any folder of Markdown files, or a Notion
  export (.zip, “Markdown & CSV”). Everything is read on your Mac, and
  nothing is written until you have seen a preview: how many notes, where
  they will go, which tags come along, and every file left out and why.
- **A new welcome.** A first launch now opens a short tour of what
  NotaBene does, and asks how to begin: bring your notes from Obsidian, a
  Markdown folder or Notion, explore the sample course, or start with an
  empty library. Importing no longer leaves a sample course to clear away.
  Help → Welcome to NotaBene shows the tour again.
- **Help, at last.** Help → NotaBene help (⇧⌘/) explains each part of the
  app in a few lines, runs the feature you are reading about with a click,
  searches across every topic, and lists every keyboard shortcut, grouped as
  in the menu bar.
- **A tidier sidebar.** Courses, Tags, Smart folders and Templates now fold
  away with a click on their heading, showing how many items they hold, and
  stay the way you left them.
- **Folders become courses.** Top-level folders can become courses and
  their subfolders sections — or everything can go into one course, or the
  inbox. Existing courses of the same name are reused rather than doubled.
- **Links survive the move.** Wiki links, aliases (`[[Week 4|damping]]`),
  relative Markdown links and Notion’s page links all point at the right
  imported note, whatever order the notes arrive in. When two notes share a
  title — or collide with one already in your library — the deeper one gains
  its folder in the title, so a link never lands on the wrong note. Embedded
  images are stored once however many notes use them; callouts, frontmatter
  tags, `#tags`, authors and sources come across, and Obsidian comments stay
  behind.
- **Importing twice doubles nothing.** NotaBene remembers where each note
  came from. Importing the same vault again offers to update the notes that
  changed (the current version stays in history, marked “before re-import”),
  leave them alone, or import them again as copies.
- **Where a note came from.** The inspector shows the source of every
  imported note — _Physics/Week 4.md (Obsidian), 27 September 2026_ —
  including documents converted with Convert a document to note.
- **Author and source tags.** Two new tag facets, `author:` and `source:`,
  keep a researcher’s library searchable by who wrote it and where it came
  from.
- **Tasks in your calendar.** File → Export tasks to Calendar… (⇧⌥⌘X)
  writes an .ics file Apple Calendar opens: every task with a due date
  becomes an event, repeating tasks repeat, reminders become alerts, and
  exporting again updates the same events instead of adding copies.
- **Your course calendar as tasks.** File → Import a calendar as tasks…
  (⇧⌥⌘I) reads the .ics your Moodle or Canvas publishes. It keeps what looks
  like a deadline and leaves class meetings out unless you ask, shows every
  task before writing it, and importing a newer copy updates the tasks it
  made.
- **Monthly tasks stay on their day.** A task due on the 31st now returns to
  the 31st after February instead of staying on the 28th for good.
- **A quicker, surer agent.** With Anthropic, OpenAI, Mistral, Gemini and
  OpenRouter the agent now uses the provider's own tool calling: it can
  check several notes in one step and no longer trips over the shape of its
  own requests. Local models keep the previous method.
- **The agent can ask.** When a task is ambiguous — which of two courses a
  note belongs to — the agent pauses and asks, with its suggested answers as
  choices and room to type your own. It asks at most twice per task, and the
  time limit waits for you.
- **Standing instructions.** Settings → Agent access now holds conventions
  the agent follows in every task, such as “tags are in French” or “never
  archive anything in Thesis”. The review screen shows when they apply; they
  never let the agent do more than the scope you approve.
- **Links to existing notes open them.** Clicking a `[[Title]]` link that
  has no note id yet now opens the note of that title instead of creating a
  new one.

## NotaBene 1.1.0

- **Word completion from your course's vocabulary.** As you type, NotaBene
  suggests the rest of a word in grey after the caret. Tab accepts and
  Escape dismisses. Suggestions come from the recurring words in the notes of
  the open note's course, so the long terms of each subject complete after
  three letters. Accepting also puts back accents you skipped while typing
  fast. It runs entirely on your Mac, never changes a word without Tab, and
  stays out of code, the slash menu, link completion, abbreviations and
  accent composition. A list still indents on Tab whenever no suggestion is
  showing. Turn it off or change how many letters it waits for in Settings →
  Editor, or with ⌥⌘K.
- **A vocabulary for each course.** Right-click a course and choose Course
  Vocabulary… (or press ⇧⌘U) to see which words it suggests, keep the ones
  you use, and silence the ones you don't. A silenced word stays silenced
  even if your notes keep using it, which fixes a typo repeated across
  lectures. ⌥⌘V adds the word under the caret; ⇧⌥⌘V stops suggesting it.
- **Review a course's vocabulary with AI.** From the same dialog, or AI →
  Review Course Vocabulary…, your AI provider proposes spelling fixes,
  missing terms from a syllabus you paste, and acronym expansions, which
  become abbreviations. Only the course's recurring words, a short excerpt
  for each, and anything you paste are sent, never whole notes. Nothing is
  saved until you tick it.
- **Check a paragraph.** AI → Check Paragraph… (⇧⌥⌘P) proofreads the
  paragraph the caret is in for misspellings, missing accents and wrong-word
  mistakes, and leaves the course's own terms alone. Each correction can be
  unticked. Applying them is a single edit, so one undo takes them all back.
- **More useful suggestions and vocabulary view.** Completion now draws on
  the open note as well as the course, learns from suggestions you accept, and
  offers one setting for how present suggestions should be. The course
  vocabulary dialog includes a word cloud that makes frequent terms easy to
  spot.
- **Clearer AI dialogs.** Checking text and creating a diagram or mind map now
  start with a choice that explains what each action will do. The other study
  dialogs use the same source selection pattern, and the AI menu has one entry
  per dialog.
- **Polish and fixes.** Task details, dark-mode drawing previews, and parts of
  the shell have been refined. Tag actions remain accessible, and the release
  build no longer strips required native symbols. TipTap and Vitest were
  updated to address dependency alerts.

This release updates the library schema from version 7 to 8 to store each
course's vocabulary. Existing libraries are migrated automatically when they
are opened, and backups include the vocabulary.

## NotaBene 1.0.0

- **Apple Intelligence as an on-device AI provider.** On macOS 27, accept the
  command-line model terms once and enable Apple Intelligence in Settings.
  NotaBene then starts and stops the system model with the app—no Terminal
  command per session, API key, or model download. It detects the system model,
  uses Apple's supported JSON Schema mode, and keeps all requests on loopback.
- **Honest context limits.** The system model's 8,192-token window now informs
  request preflight, output limits, and Ask retrieval. Features that cannot fit
  that window—synthesis, podcasts, document layout, and the Agent—are disabled
  with an explanation, while an oversized rewrite is refused before it leaves
  the app.
- **Clearer provider failures.** Context-overflow responses are not retried,
  streamed overflow errors are surfaced instead of returning truncated text,
  and model refusals preserve the provider's explanation.

Nothing here changes the library schema.

## NotaBene 0.8.0

- **Tasks and to-dos.** A Tasks view in the sidebar with deadlines, priorities,
  courses, one level of subtasks, and repeats for the weekly problem set.
  Completing a repeating task rolls it forward to its next occurrence rather
  than closing it. Tasks link to notes both ways, and a task can be mentioned
  inline in prose as a live chip that shows its current status.
- **Reminders.** A task can carry a reminder, delivered as a macOS
  notification. Reminders fire while NotaBene is open; any that come due while
  it is closed arrive, grouped, the next time it launches. There is no
  background service, and the setting says so.
- **Tasks through MCP and the in-app agent.** Five new tools, so an agent can
  see what is due, create assignments, tick them off and link them to notes.
  As with notes, an agent can fill recoverable Trash but cannot empty it.
- **Save a web page onto a note.** Paste a URL and NotaBene fetches the page
  once, keeps the readable article, and stores it as an attachment. It previews
  inside the app, opens in your browser, can be fetched again, and turns into a
  note the same way a PDF or a DOCX does. The page is contacted only when you
  ask; images are not saved with it.

This release updates the library schema from version 5 to 7 for tasks and
task reminders. Existing libraries are migrated automatically when they are
opened.

## NotaBene 0.7.5

- **Read and annotate PDFs without leaving NotaBene.** PDF attachments now open
  in a full-window reader with page navigation, zoom, text search, persistent
  highlights, and notes. A highlighted passage can be brought into the open
  note with its source and page number intact.
- **Find text inside document attachments.** DOCX, ODT, RTF, Markdown, and
  plain-text previews have an in-document search bar with match counts and
  next/previous navigation. Search highlights clear correctly in the macOS
  WebKit view when the query is erased or the search is closed.
- **Move the library safely.** Settings can show the current library location,
  verify a destination, and move the library without risking a partial copy.
  The storage layer also exposes read-only health information before a move is
  attempted.
- **The Agent can manage a larger part of the library.** It can discover tags,
  merge notes in an explicit order, move notes to recoverable Trash, and
  restore them. Permanent deletion remains unavailable.
- **Gemini's model catalogue is current**, including the latest Flash models.

This release updates the library schema from version 4 to 5 to store PDF
annotations on attachments. Existing libraries are migrated automatically when
they are opened.

## NotaBene 0.6.2

- **Cancel now stops the model, not just the waiting.** Pressing Cancel during
  a rewrite, a summary, a set of flashcards, a mind map or a podcast script
  used to leave the model running to the end — and a cancelled summary would
  still create its note when it got there. The request is now genuinely called
  off, on a local model as much as a hosted one, and the dialog comes back the
  moment you press the button rather than when the last token lands. A cancel
  is also no longer reported as an error, because it is not one.
- **Small local models are much better at the features that need a structured
  answer.** A seven-billion-parameter model on your Mac often thinks out loud
  before answering, wraps the answer in a code fence, or writes a note with
  real line breaks inside it — all of which used to end in "the model did not
  return JSON". NotaBene now reads past the thinking and the fence, repairs
  punctuation without ever touching a word of the content, and, if the answer
  is still unreadable, shows the model what it wrote and asks once more. A
  model that answers correctly the first time is never asked twice, and every
  answer is still validated before it can reach a note.
- **The export sheet closes once the file is written**, instead of staying open
  to say it is done.
- **The AI features work again on LM Studio.** Rewrite, synthesis, flashcards,
  mind maps and podcasts asked LM Studio for its JSON mode in the wording every
  other OpenAI-compatible server accepts, and recent LM Studio builds answer
  that with `'response_format.type' must be 'json_schema' or 'text'`. NotaBene
  no longer sends the field to LM Studio: the prompt already asks for a single
  JSON object, and the answer is validated before it can reach a note either
  way. Asking questions about a note was never affected, because it asks for
  prose.

Nothing here is persisted differently: no schema change, no `SCHEMA_VERSION`
bump.

## NotaBene 0.6.1

- **Select several notes at once.** Command-click adds a note to the selection,
  shift-click takes a run of them, Escape clears it. A bar above the list says
  how many are selected and what can be done to them: move them to a course,
  add a tag, merge them, and — behind the `⋯` — export, archive, or send them to
  the trash. Right-clicking inside a selection acts on all of it, and so does
  dragging it onto a course, a section, or the inbox. In the trash the bar
  offers one thing, which is putting them all back.
- **Merge notes into one.** File → Merge Notes (⌥⌘M) folds a selection into a
  single new note. The most recently edited one leads by default and the order
  can be rearranged before anything is written; each note keeps its title as a
  heading, with its own headings moved down a level so the result has an
  outline rather than a flat run of sections. The merged note inherits the
  course when every source agreed on one, and carries all their tags. The
  originals go to the trash, are archived, or are left alone — you choose each
  time, and the choice is remembered as the default for the next one.
- **The multi-note AI features work on the selection**, which is what they were
  always written for: synthesis, flashcards, and podcasts now read the whole
  set rather than one note. They stop at ten notes, and at a length limit
  besides, and say so before a request is sent rather than after.
- A selected note's highlight no longer touches the chrome above it.

Nothing here is persisted differently: no schema change, no `SCHEMA_VERSION`
bump.

## NotaBene 0.6.0

- **A document becomes a note, on your Mac.** File → Convert a document to note
  (⌘⇧O) reads a PDF, Word, PowerPoint, Excel, OpenDocument, EPUB, RTF, CSV,
  Markdown, or plain-text file and turns it into a real NotaBene note —
  headings, paragraphs, lists, and tables, in the editor, editable. Extraction
  runs entirely in the app's own process through a bundled converter: nothing is
  uploaded, and no key is needed. An attachment you already have can be
  converted in place, from the Attachments pane or from its preview window, and
  the original file can be kept attached to the note that came out of it.
- **Optional layout by a model, which cannot rewrite your handout.** A
  converted PDF often arrives as the right words with none of the shape. The
  import dialog offers a second pass — off by default, and a separate step
  because it is the one part that leaves the machine — that asks your
  configured provider to put headings, paragraphs, and lists back. The promise
  is that the _wording_ never changes, and the promise is enforced rather than
  requested: every proposed edit is measured against the block it claims to lay
  out, and one that drops a word, rewrites a sentence, or invents more than a
  heading's worth of text is discarded. The dialog reports how many edits were
  applied and how many were refused, and a note a model shaped is recorded with
  `source: 'ai'` like every other one. Settings → AI can point **Document
  layout** at a model of its own.
- **A scanned PDF says so.** A PDF with no text layer used to be a conversion
  that produced nothing; it now fails with an OCR message that explains why.
- **More files can be attached**, including `.doc`, `.ppt`/`.pptx`, `.xls`/`.xlsx`,
  `.ods`, `.odp`, `.epub`, and `.csv`. These are stored and convertible; the
  in-app preview still covers images, audio, video, PDF, DOCX, ODT, RTF,
  Markdown, and text, and the preview button is now shown only where a preview
  actually exists.
- **The attachment viewer says DOCX.** Its badge showed the raw MIME type,
  which spells `DOCX` in fifty more characters. It now shows the file's own
  kind, with the full type on hover.

Nothing here is persisted differently: no schema change, no `SCHEMA_VERSION`
bump.

## NotaBene 0.5.1

- Settings moved to a more findable place in the shell.
- A local model endpoint is asked what it is running, so the model's real name
  is shown instead of a generic label, and a local provider is labelled as
  local.
- Minor fixes.

## NotaBene 0.5.0

- **Concentration mode is a place to write.** The mode used to collapse three
  panes, ghost the toolbar, and leave both bars sitting where they were. Chrome
  now retreats and returns: the title bar and status bar leave their edges and
  come back when the pointer reaches for them, when something inside takes
  focus, or when a modal opens — keeping their space in the layout, so the page
  never jumps. Entering records the panes you had open and leaving puts them
  back, and toggling one in between peeks it rather than ending the mode.
- **Typewriter mechanics.** The line holding the caret can be pinned at a fixed
  height while you type — but never on a click — the blocks around it recede by
  colour, and an optional block cursor replaces the caret. An opt-in typewriter
  look gives the mode warm stock, softened ink, a narrower measure, looser
  leading, and a margin rule, in both themes, leaving your chosen typeface
  alone. Everything is governed by a `focus` settings group in Settings →
  Editor; the old persisted `focusMode` boolean that nothing read is migrated
  away.
- **Ranked search behind Ask.** The note list wants AND matching — another word
  narrows the results. A question wants the opposite: requiring every word of
  "vecteur direction rotation" finds nothing, when the note you meant says "un
  vecteur propre ne tourne pas". Retrieval now runs its own ranked query over
  FTS5 with `OR` between terms and a weighted `bm25` score, ordered by
  relevance alone, so a pinned but barely-matching note cannot crowd out the
  material that answers the question.
- **Ask, scoped.** The Ask panel answers over the current note, its course, or
  the whole library, and cites the notes it drew on. Both search paths build
  their SQL through one query builder, so a filter added for the note list is a
  filter retrieval gets too.

Concentration mode also fixes a pre-existing bug it made obvious: Chromium
matches `:focus-visible` on any editable element however focus arrived, so the
global focus ring outdrew the editor's own `outline: none` and framed the note
in 2px of accent for as long as the caret was in it.

Nothing here is persisted differently: no schema change, no `SCHEMA_VERSION`
bump.

## NotaBene 0.4.0

- **Neural voices that never leave the Mac.** Settings → Speech now offers two
  optional on-device models beside the macOS system voices and the hosted
  Voxtral and Gemini engines. **Kokoro 82M Q8_0** is a 153 MB download with one
  English and one French voice, quick enough for everyday read-aloud;
  **Voxtral 4B Q4_K** is a 2.35 GB download with seven preset English and
  French voices and noticeably better prosody. Both run on Apple Silicon
  through a native runtime bundled with the app, so the text being spoken never
  leaves the machine — read aloud and spoken episodes get neural quality with
  no API key and nothing uploaded.
- **Model downloads you stay in control of.** Each model is fetched from a
  pinned Hugging Face revision, verified against a recorded SHA-256, and
  installed only after you accept its licence — Apache 2.0 for Kokoro,
  CC BY-NC 4.0 and non-commercial use for Voxtral. A download can be cancelled
  and started again later, and an installed model can be tested, unloaded from
  memory, or removed from disk.
- **Numbers are spoken, not skipped.** The grapheme-to-phoneme data Kokoro
  ships with contains no digits, so a number used to fall out of the sentence
  silently. Numbers, decimals, and temperatures are now expanded to words in
  English and French before they reach the model.
- **Search finds commands too.** The title-bar field searches commands beside
  notes, with arrow-key selection and each command's shortcut shown. It runs
  the same search ⌘K does, so the two entry points cannot drift apart.
- **NotaBene on GitHub** joins the Help menu (⌘⌥G), and external links open in
  your browser rather than failing quietly.

Voxtral synthesis was also made durable on real notes: long text is split into
chunks the model can finish, a truncated or silent chunk is regenerated instead
of shipped, and generation limits stop a runaway decode from hanging an
episode.

## NotaBene 0.3.2

- **Abbreviations.** Settings → Abbreviations holds your own typing shortcuts:
  type `tvi`, finish the word, and the note reads "théorème des valeurs
  intermédiaires". A shortcut only expands at the end of a word and never
  inside code, a lower-case one also matches its capitalised spelling, and the
  words it wrote are briefly tinted so an expansion never reads as a typo.

Editor fixes:

- **Equations work again.** Inserting one did nothing on the desktop build:
  the prompt it asked for is a no-op in the macOS web view. Equations are now
  entered in a proper dialog with a live preview, and the same dialog opens on
  a double-click to edit one. Links, which asked the same way, are fixed with
  it.
- Equations no longer render doubled in HTML exports.
- Dead-key accents work in image captions — typing `^` then `e` gives `ê`
  rather than `^e`.
- The drawing window no longer opens over the traffic lights.

## NotaBene 0.3.1

Fixes for the features 0.3.0 shipped in a rough state, plus a third speech
engine:

- Gemini neural voices as a selectable TTS engine, alongside macOS system
  voices and hosted Voxtral;
- reliable spoken-episode generation and in-app playback;
- attachment previews with zoom, and document attachments — PDF, DOCX, ODT,
  RTF, Markdown, and plain text — opening in the app instead of an external
  viewer.

## NotaBene 0.3.0

- **Ask answers from a chosen source.** The Ask panel is reworked around two
  modes: **Note only**, which answers strictly from the open note, and
  **Note + AI**, which may add clearly labelled outside knowledge.
- **A simpler speech story.** The on-device Voxtral engine is gone; the hosted
  Voxtral API remains, so no model download stands between you and a spoken
  note. A failed download can no longer leave the installer stuck.
- Interface and workflow refinements across the shell, and a Web Crypto digest
  fix that makes the browser and Tauri adapters agree.

## NotaBene 0.2.0

NotaBene 0.2 completes the local-first class-note workflow: rich authoring,
courses and search, version history and recovery, portable exports, optional
bring-your-own-provider AI, authenticated local MCP access, and study tools.

Release polish adds:

- a localized starter course on first run;
- an editable mind-map tree with collapsible/reorderable branches, PNG and
  Markdown-outline exports, and “save as note”;
- an in-app flashcard review mode;
- MP3 podcast export and note attachment;
- a command palette and anchored editor controls;
- keyboard focus containment, reduced-motion/transparency handling, and EN/FR
  locale-parity checks;
- release performance instrumentation and a documented security review.

## Known limitation, all releases

Developer ID signing/notarization and signed auto-updates are deferred. The
published DMG is ad-hoc signed only, so macOS Gatekeeper may warn or block it.
Do not distribute it as a trusted public release.
