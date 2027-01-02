/**
 * The open note and its save lifecycle.
 *
 * "Never lose a keystroke" (PRD §3, goal 3) is implemented here and nowhere
 * else. Three timers run against every edit:
 *
 *   - a journal write, so at most `JOURNAL_MS` of typing is unrecorded;
 *   - a debounce, so a pause of `AUTOSAVE_IDLE_MS` flushes to disk;
 *   - a ceiling, so continuous typing still flushes every `AUTOSAVE_MAX_MS`.
 *
 * The journal is the one that makes the guarantee cheap. A full save is a
 * transaction, a snapshot check, and a list refresh, so it cannot run on every
 * keystroke; a journal write is one upsert into a single-row-per-note table, so
 * it can. What survives a force quit is therefore not the last save — it is the
 * last quarter-second.
 *
 * A fourth cadence takes version snapshots. Save state is exposed so the status
 * bar can show it — a student who sees "Saved" never goes looking for Cmd-S.
 */
import { onNotesChanged, syncLibrary } from '@/lib/state/libraryChanges';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useUiStore } from '@/lib/state/uiStore';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { afterPaint, measureSince } from '@/lib/perf';
import { library, mcp } from '@/lib/adapters';
import { agentChange, type AgentChange } from '@/lib/notes/agentChange';
import { editorChange, sameContent, sameDoc } from '@/lib/notes/editorSteps';
import {
  alignBlocks,
  applyOps,
  opsFromEdit,
  rebaseOps,
  type BlockOps,
  type BodyEdit,
} from '@/lib/notes/coedit';
import { fail, ok, type CommandContext, type CommandResult } from '@/lib/commands/types';
import { noteTyping } from '@/lib/utils/typing';
import { withNoteWrite } from '@/lib/notes/writeQueue';
import { finishDictationBeforeNavigation } from '@/lib/recording/dictationLifecycle';
import type { Note, NoteDoc } from '@/lib/schema';
import {
  keepEditorVersionCommand,
  saveEditorNoteCommand,
} from '@/lib/commands/editorCommands';

/** Flush after this long without a keystroke. */
export const AUTOSAVE_IDLE_MS = 800;
/** …and never go longer than this under continuous typing. */
export const AUTOSAVE_MAX_MS = 5_000;
/** Crash-journal cadence. Short enough that a force quit costs a few words,
 * long enough that a fast typist is not one IPC call per character. */
export const JOURNAL_MS = 250;
/** Time-based version snapshot cadence during active editing. */
export const SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;

export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

interface EditorState {
  lastAgentChange: AgentChange | null;
  note: Note | null;
  saveState: SaveState;
  lastSavedAt: string | null;
  lastSnapshotAt: number | null;
  error: string | null;
  conflict: { mine: Note; theirs: Note } | null;

  openNote(
    noteId: string,
    options?: {
      keepCurrent?: boolean;
      /** Launch is opening the note left last time. Called instead of opening
       * it when it is gone or in Trash. */
      restoring?: () => void;
    },
  ): Promise<void>;
  closeNote(): Promise<void>;
  /** Called by the editor on every transaction. Cheap: it only marks dirty and
   * arms the timers. */
  applyDoc(doc: NoteDoc): void;
  breakHistory(): void;
  setTitle(title: string): void;
  /** Force a write now — window blur, app quit, before an AI action. */
  flush(): Promise<void>;
  resolveConflict(choice: 'mine' | 'theirs'): Promise<void>;
}

let idleTimer: ReturnType<typeof setTimeout> | null = null;
let ceilingTimer: ReturnType<typeof setTimeout> | null = null;
let journalTimer: ReturnType<typeof setTimeout> | null = null;
// Immutable tree most recently acknowledged by the core. Never advance
// it to the live buffer when typing continued during a write.
let durable: Note | null = null;
/**
 * The open note's recent revisions, by `updatedAt`: an agent describes its
 * edit against the revision it read, which the student may since have
 * saved past (`applyAgentEdit`). Only this note's, and only the last few.
 */
const revisions = new Map<string, Pick<Note, 'id' | 'title' | 'doc'>>();
// Each is a whole note as saved; drawings and mind maps make them large.
const REVISIONS_KEPT = 16;
function setDurable(note: Note | null): void {
  durable = note;
  if (!note) return;
  const [first] = revisions.values();
  if (first && first.id !== note.id) revisions.clear();
  revisions.delete(note.updatedAt);
  revisions.set(note.updatedAt, { id: note.id, title: note.title, doc: note.doc });
  if (revisions.size > REVISIONS_KEPT) revisions.delete(revisions.keys().next().value!);
}
// Capture immutable references only. Diff at flush, never on a keystroke.
let checkpoints: Note[] = [];
let lastInput: 'title' | 'body' | null = null;
function beginInput(
  state: Pick<EditorState, 'note' | 'saveState'>,
  input: 'title' | 'body',
) {
  if (state.note && state.saveState === 'dirty' && input !== lastInput) {
    checkpoints.push(state.note);
    if (checkpoints.length > 99) checkpoints.shift();
  }
  lastInput = input;
}
/**
 * The server's record of which note the editor holds (`docs/m3-coediting.md`
 * §3, piece 1): while it names a note, agents' edits to that note's text come
 * here instead of the store. Calls are chained so they land in order. A
 * failure leaves the server's record stale, which fails safe — a native write
 * the editor did not expect reaches it as a conflict, never as lost text.
 */
let lease: Promise<void> = Promise.resolve();
let leased: string | null | undefined;
function holdLease(noteId: string | null): Promise<void> {
  if (leased === noteId) return lease;
  leased = noteId;
  lease = lease.then(() => mcp.setEditorLease(noteId)).catch(() => {});
  return lease;
}
// A reloaded webview holds nothing, whatever the server last heard.
void holdLease(null);

/** Serializes durable saves. Callers such as `openNote` must be able to wait
 * for the outgoing note even when an autosave was already on the wire. */
let flushInFlight: Promise<void> | null = null;
let navigation = 0;
// Publish a timing only when navigation wins. A slow, cancelled read must
// never supply the start time for the note that stayed on screen.
let pendingOpen: { id: string; started: number; restoring: boolean } | null = null;

export function watchNotePaint(id: string): (() => void) | undefined {
  const opening = pendingOpen;
  if (!opening || opening.id !== id) return;
  let mounted = true;
  afterPaint(() => {
    if (!mounted || pendingOpen !== opening) return;
    pendingOpen = null;
    // Zero is the webview navigation origin, before modules and WASM load.
    if (opening.restoring) measureSince('notabene-restore-paint', 0);
    else measureSince('notabene-note-paint', opening.started, { noteId: id });
  });
  return () => {
    mounted = false;
  };
}

export function noteOpenStartedAt(): number | null {
  return pendingOpen?.started ?? null;
}

function clearTimers(): void {
  if (idleTimer) clearTimeout(idleTimer);
  if (ceilingTimer) clearTimeout(ceilingTimer);
  if (journalTimer) clearTimeout(journalTimer);
  idleTimer = null;
  ceilingTimer = null;
  journalTimer = null;
}

export const useEditorStore = create<EditorState>()(
  immer((set, get) => ({
    note: null,
    lastAgentChange: null,
    saveState: 'idle',
    lastSavedAt: null,
    lastSnapshotAt: null,
    error: null,
    conflict: null,

    async openNote(noteId, options) {
      const request = ++navigation;
      // Clicking back to the visible row cancels a slower open without
      // replacing an active editing session or resetting its undo history.
      if (options?.keepCurrent && get().note?.id === noteId)
        return void holdLease(noteId);
      const started = performance.now();
      if (get().note?.id !== noteId) await finishDictationBeforeNavigation();
      // Never lose the outgoing note's edits to a click on another one.
      await get().flush();
      if (get().conflict || get().saveState === 'error') return;
      // Before the read, so an agent's edit to this note either landed in
      // the store first or comes to the editor.
      await holdLease(noteId);
      const note = await library.getNote(noteId);
      const keep = () => holdLease(get().note?.id ?? null);
      if (request !== navigation) return;
      if (options?.restoring && (!note || note.trashedAt)) {
        options.restoring();
        return void keep();
      }
      // A slow read or save may have overlapped the next edit. Do not
      // replace that buffer or its base with a stale navigation result.
      if (get().saveState === 'dirty' || get().saveState === 'saving') {
        await get().flush();
        if (request !== navigation) return;
        if (get().saveState !== 'saved' || get().note?.id === noteId) return void keep();
      }
      if (get().conflict || get().saveState === 'error') return void keep();
      setDurable(note);
      checkpoints = [];
      pendingOpen =
        note && get().note?.id !== noteId
          ? { id: noteId, started, restoring: options?.restoring !== undefined }
          : null;
      set((state) => {
        state.lastAgentChange = null;
        state.note = note;
        state.saveState = 'idle';
        state.error = null;
        state.conflict = null;
        // The first write in this open session snapshots the state the user
        // opened, so history exists immediately rather than after ten minutes.
        state.lastSnapshotAt = null;
      });
      if (!note) void holdLease(null);
      measureSince('notabene-note-open', started, { noteId });
    },

    async closeNote() {
      const request = ++navigation;
      await finishDictationBeforeNavigation();
      await get().flush();
      if (request !== navigation) return;
      clearTimers();
      pendingOpen = null;
      setDurable(null);
      checkpoints = [];
      set((state) => {
        state.lastAgentChange = null;
        state.note = null;
        state.conflict = null;
        state.saveState = 'idle';
      });
      await holdLease(null);
    },

    breakHistory() {
      lastInput = null;
    },

    applyDoc(doc) {
      noteTyping();
      beginInput(get(), 'body');
      set((state) => {
        if (!state.note) return;
        state.note.doc = doc;
        state.saveState = 'dirty';
      });
      scheduleFlush();
    },

    setTitle(title) {
      noteTyping();
      beginInput(get(), 'title');
      set((state) => {
        if (!state.note) return;
        state.note.title = title;
        state.saveState = 'dirty';
      });
      scheduleFlush();
    },

    async flush() {
      if (flushInFlight) {
        await flushInFlight;
        // An edit may have landed while the previous snapshot was saving.
        // Explicit callers (notably note navigation) must write that newer
        // state too before they are allowed to continue.
        if (get().saveState === 'dirty') await get().flush();
        return;
      }

      const run = async () => {
        clearTimers();
        const { note, saveState, lastSnapshotAt } = get();
        if (!note || saveState !== 'dirty') return;
        const started = performance.now();

        set((state) => {
          state.saveState = 'saving';
        });
        try {
          const now = Date.now();
          const snapshotCause =
            lastSnapshotAt === null
              ? 'session'
              : now - lastSnapshotAt >= SNAPSHOT_INTERVAL_MS
                ? 'auto'
                : null;
          if (!durable || durable.id !== note.id || durable.updatedAt !== note.updatedAt)
            throw new Error('editor revision unavailable');
          const pending = checkpoints;
          checkpoints = [];
          let saving = note;
          let base = durable;
          let saved = await saveEditorNoteCommand(saving, snapshotCause, base, pending);
          // An agent may have tagged, filed or archived the note since it was
          // read. That moves the revision but not the text being saved, so
          // adopt it and save the same edit again rather than ask the student.
          for (
            let retry = 0;
            !saved.ok && saved.code === 'conflict' && retry < 2;
            retry++
          ) {
            const theirs = await library.getNote(note.id);
            if (!theirs || !sameContent(theirs, base)) break;
            base = theirs;
            setDurable(theirs);
            saving = { ...theirs, doc: saving.doc, title: saving.title };
            set((state) => {
              if (state.note?.id !== note.id) return;
              state.note = { ...theirs, doc: state.note.doc, title: state.note.title };
            });
            saved = await saveEditorNoteCommand(saving, snapshotCause, base, pending);
          }
          if (!saved.ok) {
            if (saved.code === 'conflict') {
              const theirs = await library.getNote(note.id);
              if (theirs) {
                set((state) => {
                  if (state.note?.id !== note.id) return;
                  state.conflict = { mine: state.note, theirs };
                  state.saveState = 'error';
                  state.error = saved.message;
                });
                return;
              }
            }
            throw new Error(saved.message);
          }
          const { note: updated, moved } = saved.value;
          setDurable(updated);
          if (snapshotCause) {
            set((state) => {
              if (state.note?.id === note.id) state.lastSnapshotAt = now;
            });
          }

          set((state) => {
            if (state.note?.id !== note.id) return;
            state.note.updatedAt = updated.updatedAt;
            state.note.plainText = updated.plainText;
            if (state.saveState === 'saving') state.saveState = 'saved';
            state.lastSavedAt = updated.updatedAt;
            state.error = null;
          });

          // Nothing else in the library moved, so the note's own row is
          // brought up to date and the list is not read again.
          await useLibraryStore.getState().applyEditorSave(updated, moved);
          measureSince('notabene-editor-autosave', started);
        } catch (error) {
          set((state) => {
            if (state.note?.id !== note.id) return;
            state.saveState = 'error';
            state.error = error instanceof Error ? error.message : String(error);
          });
        }
      };

      const noteId = get().note?.id;
      flushInFlight = noteId ? withNoteWrite(noteId, run) : run();
      try {
        await flushInFlight;
      } finally {
        flushInFlight = null;
      }
    },

    async resolveConflict(choice) {
      const conflict = get().conflict;
      if (!conflict) return;
      if (choice === 'theirs') {
        const latest = await library.getNote(conflict.theirs.id);
        if (get().conflict !== conflict) return;
        if (!latest) throw new Error('note unavailable');
        setDurable(latest);
        checkpoints = [];
        set((state) => {
          state.note = latest;
          state.saveState = 'saved';
          state.lastSavedAt = latest.updatedAt;
          state.error = null;
          state.conflict = null;
        });
        return;
      }
      const result = await keepEditorVersionCommand(conflict.mine, conflict.theirs);
      if (!result.ok) {
        if (result.code === 'conflict') {
          const latest = await library.getNote(conflict.mine.id);
          if (latest && get().conflict === conflict) {
            set({ conflict: { mine: conflict.mine, theirs: latest } });
          }
        }
        throw new Error(result.message);
      }
      if (get().conflict !== conflict) return;
      setDurable(result.value);
      checkpoints = [];
      set((state) => {
        state.note = result.value;
        state.saveState = 'saved';
        state.lastSavedAt = result.value.updatedAt;
        state.error = null;
        state.conflict = null;
      });
      await syncLibrary('notes');
    },
  })),
);

/** Adopt a command's durable version without reopening the note. Typing may
 * continue during IPC, so only replace content that still matches its base. */
export function syncEditorNote(previous: Note, updated: Note): void {
  useEditorStore.setState((state) => {
    const current = state.note;
    if (current?.id !== previous.id || current.updatedAt !== previous.updatedAt) return;
    if (state.conflict) return;

    const docEdited = !sameDoc(current.doc, previous.doc);
    const titleEdited = current.title !== previous.title;
    const docChanged = !sameDoc(updated.doc, previous.doc);
    const titleChanged = updated.title !== previous.title;
    if (docChanged || titleChanged) state.lastAgentChange = null;
    // Concurrent edits to the same content still require the student's choice.
    if ((docEdited && docChanged) || (titleEdited && titleChanged)) {
      state.conflict = { mine: current, theirs: updated };
      state.saveState = 'error';
      state.error = 'this note changed elsewhere';
      return;
    }
    setDurable(updated);
    state.note = {
      ...updated,
      // Keep the editor's own object when the text did not move: the editor
      // compares serialised trees, and a re-read differs in key order.
      doc: docEdited || !docChanged ? current.doc : updated.doc,
      title: titleEdited ? current.title : updated.title,
    };
  });
}

/**
 * Adopt what changed on the open note outside the webview — a connected
 * agent filing, tagging, archiving or trashing it through the native MCP
 * server. Its text is the editor's while it is open, so a change to the text
 * itself still goes through `syncEditorNote`'s conflict rule. A note that
 * left the view closes as it does when the student archives or trashes it,
 * after its unsaved words are written (it stays recoverable).
 */
export async function reconcileOpenNote(): Promise<void> {
  const open = useEditorStore.getState().note;
  if (!open) return;
  const left = await withNoteWrite(open.id, async () => {
    const state = useEditorStore.getState();
    const base = durable;
    if (state.note?.id !== open.id || state.conflict || base?.id !== open.id)
      return false;
    const latest = await library.getNote(open.id);
    // Trash moves and foreign-key cascades can leave the revision unchanged.
    if (
      !latest ||
      (latest.updatedAt === base.updatedAt &&
        latest.trashedAt === base.trashedAt &&
        latest.courseId === base.courseId &&
        latest.sectionId === base.sectionId &&
        latest.tagIds.length === base.tagIds.length &&
        latest.tagIds.every((id, i) => id === base.tagIds[i]))
    )
      return false;
    if (durable !== base || useEditorStore.getState().note?.id !== open.id) return false;
    syncEditorNote(base, latest);
    const wasShown = !base.archived && !base.trashedAt;
    return wasShown && (latest.archived || !!latest.trashedAt);
  });
  if (!left || useEditorStore.getState().note?.id !== open.id) return;
  // Never close over words that could not be written.
  await useEditorStore.getState().flush();
  const after = useEditorStore.getState();
  if (after.note?.id !== open.id || after.conflict || after.saveState === 'error') return;
  await after.closeNote();
  const ui = useUiStore.getState();
  if (ui.selectedNoteId === open.id) ui.selectNote(null);
}

/** What the open note's editor tells the store about itself. */
export interface CoEditor {
  /** An IME composition is open: the text being composed is not in the
   * document yet, so an outside write waits for it. */
  composing(): boolean;
}
let coEditor: CoEditor | null = null;
export function registerCoEditor(handle: CoEditor): () => void {
  coEditor = handle;
  return () => {
    if (coEditor === handle) coEditor = null;
  };
}
const COMPOSITION_WAIT_MS = 3_000;

/** An agent's edit to a note, as `update_note` gives it. */
export interface AgentNoteEdit {
  noteId: string;
  /** The revision the agent read. */
  baseUpdatedAt: string;
  title?: string;
  body?: BodyEdit;
  courseId?: string | null;
  sectionId?: string | null;
  archived?: boolean;
}

/**
 * An agent's edit to the note the student has open, merged with what the
 * student typed since the agent read it (`docs/m3-coediting.md` §4) — level
 * 3, "Together". The edit is moved onto the student's latest blocks and
 * committed as the agent's (its own version, and the student's ⌘Z stops
 * at it); the editor then takes only the blocks that changed, keeping the
 * caret. An edit to a block the student also changed is refused by index:
 * the agent yields and reads again. Returns `null` when the editor does not
 * hold the note, for the store's own path.
 */
export async function applyAgentEdit(
  edit: AgentNoteEdit,
  context: CommandContext,
): Promise<CommandResult<Note> | null> {
  const editor = useEditorStore.getState();
  if (editor.note?.id !== edit.noteId) return null;
  if (editor.conflict)
    return fail(
      'conflict',
      'The student is choosing between two versions of this note. Try again once they have.',
    );
  // Write the student's words first, so the merge works on saved text.
  for (
    let round = 0;
    round < 3 && useEditorStore.getState().saveState === 'dirty';
    round++
  )
    await useEditorStore.getState().flush();
  const flushed = useEditorStore.getState();
  if (flushed.note?.id !== edit.noteId) return null;
  if (flushed.saveState === 'error')
    return fail('conflict', 'The note could not be saved in NotaBene. Try again later.');

  // Outside the write queue, so autosave and the journal keep running.
  const waitUntil = Date.now() + COMPOSITION_WAIT_MS;
  while (coEditor?.composing() && Date.now() < waitUntil)
    await new Promise((resolve) => setTimeout(resolve, 50));
  if (coEditor?.composing())
    return fail(
      'conflict',
      'The student is in the middle of typing a character in this note. Try again in a moment.',
    );
  return withNoteWrite(edit.noteId, async (): Promise<CommandResult<Note> | null> => {
    for (let attempt = 0; ; attempt++) {
      const state = useEditorStore.getState();
      const before = durable;
      if (state.note?.id !== edit.noteId || before?.id !== edit.noteId) return null;
      if (state.conflict)
        return fail('conflict', 'This note has a conflict to resolve first.');
      const base =
        before.updatedAt === edit.baseUpdatedAt
          ? before
          : revisions.get(edit.baseUpdatedAt);
      if (!base)
        return fail('conflict', 'the note changed after it was read', {
          expectedUpdatedAt: edit.baseUpdatedAt,
          actualUpdatedAt: before.updatedAt,
        });
      const merged = mergeAgainst(base, before, edit);
      if (!merged.ok) return merged;
      let saved: Note | null;
      try {
        saved = await library.editNote({
          noteId: edit.noteId,
          baseUpdatedAt: before.updatedAt,
          patch: {
            title: merged.value.title,
            doc: merged.value.doc,
            courseId: edit.courseId,
            sectionId: edit.sectionId,
            archived: edit.archived,
          },
          history: { source: context.source, cause: context.snapshotCause ?? null },
          runId: context.agentRunId ?? null,
        });
      } catch (error) {
        return fail('storage_failed', String(error));
      }
      if (!saved) {
        // Only metadata moved under it (a tag, a course): adopt and go again.
        const theirs = await library.getNote(edit.noteId);
        if (
          attempt === 0 &&
          theirs &&
          durable === before &&
          sameContent(theirs, before)
        ) {
          syncEditorNote(before, theirs);
          continue;
        }
        return fail('conflict', 'the note changed after it was read', {
          expectedUpdatedAt: edit.baseUpdatedAt,
          actualUpdatedAt: theirs?.updatedAt,
        });
      }
      mirrorAgentEdit(
        before,
        saved,
        merged.value.ops,
        context.agentRunId ? undefined : context.agentName,
      );
      return ok(saved);
    }
  });
}

type Merged = { title?: string; doc?: NoteDoc; ops: BlockOps | null };

function mergeAgainst(
  base: Pick<Note, 'title' | 'doc'>,
  latest: Note,
  edit: AgentNoteEdit,
): CommandResult<Merged> {
  if (
    edit.title !== undefined &&
    latest.title !== base.title &&
    latest.title !== edit.title
  )
    return fail(
      'conflict',
      'The student renamed this note since you read it. Read it again before changing the title.',
      { title: latest.title },
    );
  if (!edit.body) return ok({ title: edit.title, ops: null });
  const ops = opsFromEdit(base.doc.content, edit.body);
  if (!ops.ok) return fail('invalid_input', ops.message);
  const moved = rebaseOps(
    ops.ops,
    alignBlocks(base.doc.content, latest.doc.content),
    latest.doc.content.length,
  );
  if (!moved.ok && edit.body.content)
    return fail(
      'conflict',
      'The student changed this note since you read it, so its text was not replaced. Nothing was written. Read the note again, and patch the blocks you mean to change rather than replacing the whole text.',
      { actualUpdatedAt: latest.updatedAt },
    );
  if (!moved.ok) {
    const list = moved.blocked.join(', ');
    return fail(
      'conflict',
      `The student changed block ${list} since you read the note, so your edit to it was not made. Nothing was written. Read the note again and patch the blocks as they are now.`,
      { blocks: moved.blocked, actualUpdatedAt: latest.updatedAt },
    );
  }
  return ok({
    title: edit.title,
    doc: { ...latest.doc, content: applyOps(latest.doc.content, moved.ops) },
    ops: moved.ops,
  });
}

/**
 * Hand the editor what the agent wrote. The student may have typed while it
 * was being saved: the same operations go onto their live blocks, so their
 * words stay as they are, unsaved, on top of the agent's version. If they
 * typed into the very block the agent changed, the two versions are shown
 * side by side as any conflict is.
 */
function mirrorAgentEdit(
  before: Note,
  saved: Note,
  ops: BlockOps | null,
  name?: string,
): void {
  useEditorStore.setState((state) => {
    const live = state.note;
    if (live?.id !== saved.id) return;
    const titleTyped = live.title !== before.title;
    const docTyped = !sameDoc(live.doc, before.doc);
    let content = live.doc.content;
    if (ops) {
      const moved = docTyped
        ? rebaseOps(
            ops,
            alignBlocks(before.doc.content, live.doc.content),
            live.doc.content.length,
          )
        : { ok: true as const, ops };
      if (!moved.ok) {
        setDurable(saved);
        state.conflict = { mine: { ...live, updatedAt: saved.updatedAt }, theirs: saved };
        state.saveState = 'error';
        state.error = 'this note changed elsewhere';
        return;
      }
      content = applyOps(live.doc.content, moved.ops);
      // With nothing typed meanwhile the result is the saved note, so the
      // agent's blocks are taken as the store wrote them, never as parsed.
      if (!docTyped && content.length === saved.doc.content.length) {
        const kept = new Set(live.doc.content);
        content = content.map((block, index) =>
          kept.has(block) ? block : saved.doc.content[index]!,
        );
      }
    }
    const title = titleTyped ? live.title : saved.title;
    if (titleTyped && saved.title !== before.title && saved.title !== live.title) {
      setDurable(saved);
      state.conflict = { mine: { ...live, updatedAt: saved.updatedAt }, theirs: saved };
      state.saveState = 'error';
      state.error = 'this note changed elsewhere';
      return;
    }
    setDurable(saved);
    state.lastAgentChange = agentChange(before, saved, ops, name);
    // Typed-but-unsaved words were relative to the old revision.
    if (docTyped || titleTyped) checkpoints = [];
    state.note = {
      ...saved,
      title,
      // Keep the live objects for untouched blocks: the editor matches them
      // by identity and leaves those blocks, and the caret, alone.
      doc: ops ? { ...live.doc, content } : live.doc,
    };
    if (!docTyped && !titleTyped) {
      state.saveState = 'saved';
      state.lastSavedAt = saved.updatedAt;
    }
  });
}

onNotesChanged(() => {
  void reconcileOpenNote().catch((error: unknown) => {
    useLibraryStore.setState({ error: String(error) });
  });
});

function scheduleFlush(): void {
  const flush = () => void useEditorStore.getState().flush();

  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(flush, AUTOSAVE_IDLE_MS);

  // Only arm the ceiling once per dirty streak — re-arming it on every
  // keystroke would make it a second debounce and it would never fire.
  if (!ceilingTimer) {
    ceilingTimer = setTimeout(flush, AUTOSAVE_MAX_MS);
  }

  // Continuous typing must not keep pushing the recovery checkpoint out.
  if (!journalTimer) journalTimer = setTimeout(writeJournal, JOURNAL_MS);
}

/**
 * Record in-flight state ahead of the save. A failure here is swallowed on
 * purpose: the journal is a safety net under autosave, and an app that
 * interrupted someone's typing to report that its safety net hiccuped would be
 * trading a real problem for a hypothetical one. A journal that stops working
 * shows up as `saveState`, which is the signal that actually matters.
 */
function writeJournal(): void {
  journalTimer = null;
  const { note, saveState } = useEditorStore.getState();
  if (!note || saveState !== 'dirty') return;

  // The same per-note queue orders journal writes, autosave and external
  // commands. Read the base inside it, after any earlier save has landed.
  void withNoteWrite(note.id, async () => {
    const current = useEditorStore.getState();
    if (
      current.saveState !== 'dirty' ||
      current.note?.id !== note.id ||
      durable?.id !== note.id ||
      durable.updatedAt !== current.note.updatedAt
    )
      return;
    if (await library.journalSteps(editorChange(durable, current.note))) return;
    // A competing edit invalidates every path in this batch. The current
    // buffer may already include keystrokes made while IPC was in flight.
    const theirs = await library.getNote(note.id);
    // Only metadata moved (an agent tagged or filed the note): adopt it, and
    // the next journal write or save lands on the new revision.
    if (theirs && durable?.id === note.id && sameContent(theirs, durable)) {
      syncEditorNote(durable, theirs);
      return;
    }
    useEditorStore.setState((state) => {
      if (state.note?.id !== note.id || state.conflict) return;
      if (theirs) state.conflict = { mine: state.note, theirs };
      state.saveState = 'error';
      state.error = 'this note changed elsewhere';
    });
  }).catch(() => {});
}
