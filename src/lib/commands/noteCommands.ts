/**
 * Note mutations.
 *
 * Every function here does the same four things, in the same order: validate
 * the input against the schema, snapshot when the change is destructive enough
 * to want an undo point, write through the adapter, then refresh the read
 * caches. Callers — the editor, the AI diff panel, the MCP bridge — get a
 * `CommandResult` and never touch `library` directly.
 */
import { semanticSupplements } from '@/lib/search/semantic';
import { syncLibrary } from '@/lib/state/libraryChanges';
import { z } from 'zod';
import i18n from '@/lib/i18n';
import { assets, library } from '@/lib/adapters';
import { newId, NoteDocSchema, type Note, type NoteSummary } from '@/lib/schema';
import type { NewNote, NoteSelection } from '@/lib/adapters/library/wire.generated';
import { undoText, type AgentChange } from '@/lib/notes/agentChange';
import { withNoteWrite } from '@/lib/notes/writeQueue';
import { useLibraryStore } from '@/lib/state/libraryStore';
import {
  applyAgentEdit,
  syncEditorNote,
  useEditorStore,
  type AgentNoteEdit,
} from '@/lib/state/editorStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { useUiStore } from '@/lib/state/uiStore';
import { SNAPSHOT_RETENTION_POLICIES } from '@/lib/history/retention';
import { resolveSearch } from '@/lib/search/query';
import { withSuggestions, wordsToCheck } from '@/lib/search/suggestion';
import { purgeTrashedTasksCommand } from './taskCommands';
import {
  cancelledIfRequested,
  fail,
  ok,
  USER,
  type CommandContext,
  type CommandResult,
} from './types';

const CreateNoteInput = z.object({
  title: z.string().max(500).optional(),
  courseId: z.string().nullable().optional(),
  sectionId: z.string().nullable().optional(),
  doc: NoteDocSchema.optional(),
  tagIds: z.array(z.string()).optional(),
});
export type CreateNoteInput = z.infer<typeof CreateNoteInput>;

const isoDateTime = z.string().datetime({ offset: true });

/**
 * What `createNotesCommand` accepts beyond a single create: the fields only an
 * importer has.
 *
 * Kept off `CreateNoteInput`, which the MCP tools and the in-app agent reach —
 * an agent choosing a note's id, or claiming it was imported from somewhere,
 * is not a capability anyone meant to hand out. Zod strips unknown keys, so
 * passing these to a single create does nothing.
 */
const BatchNoteInput = CreateNoteInput.extend({
  /** Pre-minted, so notes in one batch can link to each other by id before
   * any of them exists. */
  id: z.string().min(1).max(64).optional(),
  importKey: z.string().min(1).max(2_000).nullable().optional(),
  importedAt: isoDateTime.optional(),
  /** `{meetingId}:{YYYY-MM-DD}` — only `lecture.start` writes it. */
  lectureKey: z.string().min(1).max(200).nullable().optional(),
  /** The source file's own dates, so a migrated library keeps its order. */
  createdAt: isoDateTime.optional(),
  updatedAt: isoDateTime.optional(),
});
export type BatchNoteInput = z.infer<typeof BatchNoteInput>;

const UpdateNoteInput = z.object({
  noteId: z.string().min(1),
  /** Optimistic-concurrency guard used by external writers. When supplied,
   * the write only lands if the note is still the version the caller read. */
  baseUpdatedAt: z.string().datetime().optional(),
  title: z.string().max(500).optional(),
  doc: NoteDocSchema.optional(),
  courseId: z.string().nullable().optional(),
  sectionId: z.string().nullable().optional(),
  tagIds: z.array(z.string()).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
});
export type UpdateNoteInput = z.infer<typeof UpdateNoteInput>;

/**
 * A read, not a mutation — and deliberately not `libraryStore.refreshNotes`.
 *
 * The command palette searches while you type, and `refreshNotes` replaces the
 * note list the palette is floating over. Typing three letters would leave the
 * app showing the results of a search the user abandoned as soon as they picked
 * something. This returns results and touches no state at all.
 */
export async function searchNotesCommand(
  text: string,
  limit = 8,
  onTextResults?: (notes: NoteSummary[], hasText: boolean) => void,
): Promise<CommandResult<NoteSummary[]>> {
  const raw = text.trim();
  if (!raw) return ok([]);
  try {
    const { courses, tags } = useLibraryStore.getState();
    const { unresolvable, ...query } = resolveSearch(raw, courses, tags);
    if (unresolvable) return ok([]);
    const resolved = {
      scope: 'live',
      sort: 'relevance',
      pdfPages: true,
      ...query,
      limit,
    } as const;
    const lexical = await library.queryNotes(resolved);
    onTextResults?.(lexical, !!query.text);
    const extra = await semanticSupplements(
      resolved,
      lexical,
      limit - lexical.length,
      'palette',
    );
    return ok([...lexical, ...extra]);
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
}

/** Fewer than this is the note just edited, on its way in within seconds. */
const UNREAD_WORTH_SAYING = 5;

/** How many notes a search by meaning is still missing, or 0. */
export async function meaningUnreadCommand(): Promise<number> {
  const unread = await library.meaningUnread?.().catch(() => null);
  return unread && unread >= UNREAD_WORTH_SAYING ? unread : 0;
}

/**
 * A search that found nothing, respelled with words the library holds, or
 * `null`. Offered, never applied: only one that finds something is worth
 * offering, so it is counted first. `courseId` keeps the count in the scope the
 * student is searching.
 */
export async function suggestSearchCommand(
  raw: string,
  courseId?: string,
): Promise<string | null> {
  const words = wordsToCheck(raw);
  if (!library.suggestWords || !words.length) return null;
  try {
    const found = await library.suggestWords(words);
    const corrections = new Map<string, string>();
    words.forEach((word, index) => {
      const correction = found[index];
      if (correction) corrections.set(word, correction);
    });
    const suggestion = withSuggestions(raw, corrections);
    if (!suggestion) return null;
    const { courses, tags } = useLibraryStore.getState();
    const { unresolvable, ...query } = resolveSearch(suggestion, courses, tags);
    if (unresolvable) return null;
    const count = await library.countNotes({
      scope: 'live',
      pdfPages: true,
      ...query,
      ...(courseId && { courseId }),
    });
    return count > 0 ? suggestion : null;
  } catch {
    // A search with no suggestion is still a search.
    return null;
  }
}

/**
 * The note a `[[Title]]` with no id points at — a read, like the search above.
 *
 * Every hand-typed link and every imported one starts without an id. Clicking
 * one used to create a note of that title unconditionally, which for an
 * imported vault meant a second copy of a note that was already there.
 */
export async function resolveWikiTitleCommand(title: string): Promise<string | null> {
  try {
    return await library.resolveWikiTitle(title);
  } catch {
    return null;
  }
}

export async function createNoteCommand(
  input: CreateNoteInput,
  context: CommandContext = USER,
): Promise<CommandResult<Note>> {
  const result = await applyNoteCreate(input, context);
  if (!result.ok) return result;
  // The note is already durable. A stale read cache can repair itself on the
  // next query; reporting the creation as failed would invite a retry and a
  // duplicate note, and would hide the created id from whole-run undo.
  await syncLibrary('notes').catch(() => {});
  return result;
}

/**
 * `createNoteCommand` without the read-cache refresh.
 *
 * The counterpart to `applyNoteUpdate`, which this file has had all along —
 * and for the same reason: a caller writing many notes refreshes once at the
 * end, because looping the public command re-runs the note list's query, and
 * every course, tag and count behind it, for each note written.
 */
export async function applyNoteCreate(
  input: CreateNoteInput,
  context: CommandContext = USER,
): Promise<CommandResult<Note>> {
  const cancelled = cancelledIfRequested<Note>(context);
  if (cancelled) return cancelled;
  const parsed = CreateNoteInput.safeParse(input);
  if (!parsed.success)
    return fail('invalid_input', 'invalid note input', parsed.error.issues);
  try {
    const [note] = await library.createNotes([{ ...parsed.data, id: newId() }]);
    if (!note) return fail('storage_failed', i18n.t('save.error'));
    return ok(note);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

/**
 * How many notes go into one `invoke`.
 *
 * A whole vault in a single call is one enormous serialised payload held three
 * times over — in the webview, in the IPC buffer, and in Rust — before a byte
 * of it reaches SQLite. Chunking is a payload decision and not a correctness
 * one: each chunk is its own transaction and resolves its own cross-references,
 * and the back-fill means links that span a chunk boundary still resolve when
 * the later chunk lands.
 */
const WRITE_CHUNK = 250;

/**
 * Create many notes, refreshing the read caches once.
 *
 * Every note is validated before any is written, so a bad one in the middle of
 * a vault import is reported by position rather than discovered halfway
 * through. Nothing is partially applied within a chunk; a failure part-way
 * through a large import leaves the chunks that already committed, which is
 * why the failure names how many landed.
 */
export async function createNotesCommand(
  inputs: BatchNoteInput[],
  context: CommandContext = USER,
): Promise<CommandResult<Note[]>> {
  const cancelled = cancelledIfRequested<Note[]>(context);
  if (cancelled) return cancelled;
  if (!inputs.length) return ok([]);

  const pending: NewNote[] = [];
  const ids = new Set<string>();
  for (const [index, input] of inputs.entries()) {
    const parsed = BatchNoteInput.safeParse(input);
    if (!parsed.success) {
      return fail('invalid_input', `invalid note input at ${index}`, {
        index,
        issues: parsed.error.issues,
      });
    }
    const id = parsed.data.id ?? newId();
    if (ids.has(id)) {
      return fail('invalid_input', `invalid note input at ${index}`, {
        index,
        issues: 'duplicate id',
      });
    }
    ids.add(id);
    pending.push({ ...parsed.data, id });
  }

  const notes: Note[] = [];
  try {
    for (let start = 0; start < pending.length; start += WRITE_CHUNK) {
      const stopped = cancelledIfRequested<Note[]>(context);
      if (stopped) {
        await syncLibrary('notes').catch(() => {});
        return stopped;
      }
      const chunk = pending.slice(start, start + WRITE_CHUNK);
      notes.push(...(await library.createNotes(chunk)));
    }
  } catch (error) {
    // Say what landed. An import that reports only "storage failed" leaves
    // someone unable to tell whether to retry it or clean up after it.
    await syncLibrary('notes').catch(() => {});
    return fail('storage_failed', String(error), { written: notes.length });
  }

  await syncLibrary('notes').catch(() => {});
  return ok(notes);
}

export async function updateNoteCommand(
  input: UpdateNoteInput,
  context: CommandContext = USER,
): Promise<CommandResult<Note>> {
  const result = await applyNoteUpdate(input, context);
  if (result.ok) useLibraryStore.getState().previewNote(result.value);
  await syncLibrary('notes');
  return result;
}

/**
 * `updateNoteCommand` without the read-cache refresh.
 *
 * Exported for `bulkCommands`, which writes a whole selection and then
 * refreshes once. Looping the public command instead would re-run the note
 * list's query — and every course, tag and count behind it — for each of
 * twelve notes, and the intermediate states are ones nobody ever sees.
 */
export async function applyNoteUpdate(
  input: UpdateNoteInput,
  context: CommandContext = USER,
): Promise<CommandResult<Note>> {
  const cancelled = cancelledIfRequested<Note>(context);
  if (cancelled) return cancelled;
  const parsed = UpdateNoteInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid note input', parsed.error.issues);
  }

  if (useEditorStore.getState().note?.id === parsed.data.noteId) {
    await useEditorStore.getState().flush();
  }
  return withNoteWrite(parsed.data.noteId, () => applyNotePatch(parsed.data, context));
}

async function applyNotePatch(
  input: UpdateNoteInput,
  context: CommandContext,
): Promise<CommandResult<Note>> {
  const cancelled = cancelledIfRequested<Note>(context);
  if (cancelled) return cancelled;
  const existing = await library.getNote(input.noteId);
  if (!existing) return fail('not_found', `no note ${input.noteId}`);
  const stopped = cancelledIfRequested<Note>(context);
  if (stopped) return stopped;

  const { noteId, baseUpdatedAt = existing.updatedAt, ...patch } = input;
  let updated: Note | null;
  try {
    updated = await library.editNote({
      noteId,
      baseUpdatedAt,
      patch,
      history: { source: context.source, cause: context.snapshotCause ?? null },
      runId: context.agentRunId ?? null,
    });
    if (!updated) {
      const current = await library.getNote(existing.id);
      return fail('conflict', 'the note changed after it was read', {
        expectedUpdatedAt: baseUpdatedAt,
        actualUpdatedAt: current?.updatedAt,
      });
    }
  } catch (error) {
    return fail('storage_failed', String(error));
  }
  syncEditorNote(existing, updated);
  const retention = useSettingsStore.getState().settings.snapshotRetention;
  void library
    .pruneSnapshots(existing.id, SNAPSHOT_RETENTION_POLICIES[retention])
    .catch(() => {
      // Retention is housekeeping. A saved edit must stay successful if
      // thinning old versions fails; the safe failure mode is keeping more.
    });

  return ok(updated);
}

/**
 * An agent's edit to the note open in the editor, merged with what the
 * student typed meanwhile (`applyAgentEdit`). `null` when the editor does
 * not hold the note, so the caller takes `updateNoteCommand`'s path.
 */
export async function coeditOpenNoteCommand(
  edit: AgentNoteEdit,
  context: CommandContext,
): Promise<CommandResult<Note> | null> {
  const cancelled = cancelledIfRequested<Note>(context);
  if (cancelled) return cancelled;
  const result = await applyAgentEdit(edit, context);
  if (!result) return null;
  if (result.ok) {
    useLibraryStore.getState().previewNote(result.value);
    const retention = useSettingsStore.getState().settings.snapshotRetention;
    void library
      .pruneSnapshots(edit.noteId, SNAPSHOT_RETENTION_POLICIES[retention])
      .catch(() => {});
    await syncLibrary('notes');
  }
  return result;
}

/** Restore only the last agent text edit. The write command rechecks
 * the revision if another save lands between this decision and commit. */
export async function undoAgentTextCommand(change: AgentChange): Promise<boolean> {
  const editor = useEditorStore.getState();
  if (editor.lastAgentChange !== change) return false;
  await editor.flush();
  const current = useEditorStore.getState();
  if (
    current.lastAgentChange !== change ||
    !current.note ||
    current.conflict ||
    current.saveState !== 'saved'
  )
    return false;
  const patch = undoText(change, current.note);
  if (!patch) return false;
  const result = await updateNoteCommand(
    { noteId: current.note.id, baseUpdatedAt: current.note.updatedAt, ...patch },
    { source: 'user', snapshotCause: 'restore' },
  );
  if (result.ok && useEditorStore.getState().lastAgentChange === change)
    useEditorStore.setState({ lastAgentChange: null });
  return result.ok;
}

/** Both halves of Trash on one cutoff. Notes and tasks share the bin, so they
 * share the retention: a task that outlived its notes would be a bin the
 * student cannot reason about. */
export async function purgeExpiredTrashCommand(
  retentionDays = useSettingsStore.getState().settings.trashRetentionDays,
): Promise<CommandResult<number>> {
  const cutoff = new Date(Date.now() - Math.max(0, retentionDays) * 86_400_000);
  try {
    const removed = await library.purgeTrash(cutoff.toISOString());
    await purgeTrashedTasksCommand(cutoff.toISOString());
    await collectAssetGarbageCommand();
    await syncLibrary('notes');
    return ok(removed);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

export async function emptyTrashCommand(): Promise<CommandResult<number>> {
  try {
    const now = new Date().toISOString();
    const removed = await library.purgeTrash(now);
    const tasks = await purgeTrashedTasksCommand(now);
    await collectAssetGarbageCommand();
    const editor = useEditorStore.getState();
    if (editor.note?.trashedAt) await editor.closeNote();
    useUiStore.getState().selectNote(null);
    await syncLibrary('notes');
    return ok(removed + (tasks.ok ? tasks.value : 0));
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

/** Reclaim content-addressed blobs no note, version, template, journal row or
 * attachment can reach. The desktop adapter computes reachability atomically. */
export async function collectAssetGarbageCommand(): Promise<
  CommandResult<{ removed: number; bytes: number }>
> {
  try {
    const result = await assets.collectGarbage();
    if (result.removed > 0) {
      await useSettingsStore.getState().update({
        lastAssetReclaimedBytes: result.bytes,
        lastAssetReclaimedAt: new Date().toISOString(),
      });
    }
    return ok(result);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

/** One transaction checks the selection and updates only its position or Trash state. */
export async function applyNoteSelection(
  command: NoteSelection,
  context: CommandContext,
): Promise<CommandResult<number>> {
  if (!command.ids.length) return fail('invalid_input', 'nothing selected');
  if (context.signal?.aborted) return fail('cancelled', 'cancelled');
  try {
    const editor = useEditorStore.getState();
    if (
      command.kind === 'trash' &&
      command.trashed &&
      editor.note &&
      command.ids.includes(editor.note.id)
    ) {
      await editor.flush();
      const current = useEditorStore.getState();
      if (current.note?.id === editor.note.id && current.saveState === 'error') {
        return fail(
          current.conflict ? 'conflict' : 'storage_failed',
          current.error ?? i18n.t('save.error'),
        );
      }
    }
    const stopped = cancelledIfRequested<number>(context);
    if (stopped) return stopped;
    const plan = await library.applyNoteSelection(command);
    switch (plan.kind) {
      case 'missing':
        return fail('not_found', `no note ${plan.noteId}`);
      case 'invalid':
        return fail('invalid_input', i18n.t('error.invalidInput'), {
          noteId: plan.noteId,
        });
      case 'conflict':
        return fail('conflict', 'a note changed after it was read', {
          noteId: plan.noteId,
          expectedUpdatedAt: plan.expectedUpdatedAt,
          actualUpdatedAt: plan.actualUpdatedAt,
        });
      case 'apply': {
        useEditorStore.setState((state) => {
          const note = state.note;
          if (!note) return;
          const row = plan.changes.find((item) => item.id === note.id);
          if (row) {
            note.order = row.order;
            note.trashedAt = row.trashedAt;
          }
        });
        return ok(plan.changes.length);
      }
    }
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

async function runNoteSelection(
  command: NoteSelection,
  context: CommandContext,
): Promise<CommandResult<void>> {
  const result = await applyNoteSelection(command, context);
  if (!result.ok) return result;
  const editor = useEditorStore.getState();
  if (
    command.kind === 'trash' &&
    command.trashed &&
    editor.note &&
    command.ids.includes(editor.note.id)
  )
    await editor.closeNote();
  await syncLibrary('notes');
  return ok(undefined);
}

export function trashNoteCommand(noteId: string, context: CommandContext = USER) {
  return runNoteSelection(
    { kind: 'trash', ids: [noteId], trashed: true, bases: null },
    context,
  );
}

export function restoreNoteCommand(noteId: string, context: CommandContext = USER) {
  return runNoteSelection(
    { kind: 'trash', ids: [noteId], trashed: false, bases: null },
    context,
  );
}

export function reorderNotesCommand(
  orderedIds: string[],
  context: CommandContext = USER,
) {
  return runNoteSelection({ kind: 'reorder', ids: orderedIds }, context);
}

/**
 * Roll a note back to an earlier snapshot. Restoring writes a *new* version
 * rather than rewinding history, so a mistaken restore is itself undoable
 * (PRD §5.4).
 */
export async function restoreSnapshotCommand(
  snapshotId: string,
  context: CommandContext = USER,
): Promise<CommandResult<Note>> {
  const snapshot = await library.getSnapshot(snapshotId);
  if (!snapshot) return fail('not_found', `no snapshot ${snapshotId}`);

  return updateNoteCommand(
    { noteId: snapshot.noteId, doc: snapshot.doc, title: snapshot.title },
    { ...context, snapshotCause: 'restore' },
  );
}
