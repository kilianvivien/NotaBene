import { library } from '@/lib/adapters';
import type { NoteSummary } from '@/lib/schema';
import type { LibraryChange } from '@/lib/adapters/library/wire.generated';
import { invalidateVocabulary } from '@/lib/vocabulary/cache';
import { attachmentsChanged } from './attachmentStore';
import { useUiStore } from './uiStore';
import { currentNoteQuery, loadedSectionCourses, useLibraryStore } from './libraryStore';

const pending = new Set<LibraryChange>();
let draining: Promise<void> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let subscribed = false;
let notesChanged: (() => void) | undefined;

/** The editor registers here to adopt changes made to its note outside the
 * webview (a native MCP write). It is told, never awaited: a save holds the
 * note's write queue while it waits for this reconciliation. */
export function onNotesChanged(listener: () => void) {
  notesChanged = listener;
}

async function reconcile(changes: Set<LibraryChange>) {
  const state = useLibraryStore.getState();
  const changed = (...names: LibraryChange[]) =>
    changes.has('library') || names.some((name) => changes.has(name));
  const reads: Promise<void>[] = [];
  if (changed('courseDeleted', 'vocabulary')) invalidateVocabulary();
  if (changed('attachments')) attachmentsChanged();
  if (changed('courses', 'courseDeleted')) reads.push(state.refreshCourses());
  if (changed('notes', 'tagLinks', 'courseDeleted', 'sectionDeleted', 'review'))
    notesChanged?.();
  const sections = new Set<string>();
  const edits = new Set<string>();
  for (const change of changes) {
    if (typeof change === 'string') continue;
    if ('sections' in change) sections.add(change.sections);
    else if ('taskUpdated' in change) edits.add(change.taskUpdated);
  }
  if (changed('courseDeleted', 'sectionDeleted')) {
    for (const id of loadedSectionCourses()) sections.add(id);
  }
  for (const id of sections) reads.push(state.refreshSections(id));
  if (changed('tags', 'tagLinks')) reads.push(state.refreshTags());
  if (changed('tasks', 'review', 'tagLinks', 'courseDeleted') || edits.size > 1)
    reads.push(state.refreshTasks());
  else {
    for (const id of edits) reads.push(state.refreshTask(id));
    if (changed('notes', 'taskLinks')) reads.push(state.refreshTaskLinks());
  }
  if (changed('savedSearches')) reads.push(state.refreshSavedSearches());
  if (changed('templates', 'courseDeleted')) reads.push(state.refreshTemplates());
  if (changes.has('library')) reads.push(state.refreshPendingRecoveries());

  // A page is ordered and filtered in SQLite. Re-evaluate only when a
  // changed domain can affect its membership, ranking or snippets.
  const q = currentNoteQuery();
  if (
    changed('notes', 'review', 'courseDeleted', 'sectionDeleted', 'tagLinks') ||
    (changed('courses', 'tags') && (q.text || q.textExpression)) ||
    (changes.has('attachments') &&
      (q.has?.includes('attachment') || q.text || q.textExpression)) ||
    (changes.has('pdfIndex') && q.pdfPages)
  )
    reads.push(state.refreshCurrentView());
  const before = state.notes;
  const results = await Promise.allSettled(reads);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  await deselectLeft(before);
}

/** Selected notes that an agent, or anything else, sent to Trash or the
 * archive, or brought back. The student no longer sees them as selected, and
 * the next thing done to the selection must not reach them. */
async function deselectLeft(before: NoteSummary[]) {
  const { multiSelection, setMultiSelection } = useUiStore.getState();
  if (!multiSelection.length) return;
  const shown = new Set(useLibraryStore.getState().notes.map((note) => note.id));
  const left = new Set<string>();
  for (const row of before) {
    if (shown.has(row.id) || !multiSelection.includes(row.id)) continue;
    const note = await library.getNote(row.id);
    if (!note || note.archived !== row.archived || note.trashedAt !== row.trashedAt)
      left.add(row.id);
  }
  if (!left.size) return;
  setMultiSelection(useUiStore.getState().multiSelection.filter((id) => !left.has(id)));
}

function flush(): Promise<void> {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  if (draining) return draining.then(flush, flush);
  if (!pending.size) return Promise.resolve();
  const batch = new Set(pending);
  pending.clear();
  draining = reconcile(batch).finally(() => {
    draining = undefined;
  });
  return draining;
}

/** A burst of commits (bulk operations or PDF backfill) needs one read per
 * affected cache. A journal or snapshot write has no list to invalidate. */
function receive(change: LibraryChange) {
  if (change === 'journal' || change === 'snapshots' || change === 'assets') return;
  // The editor's own save: it updates its row itself (`applyEditorSave`).
  if (typeof change === 'object' && 'noteEdited' in change) return;
  // The slower PDF backfill timer must not hold up an interactive edit.
  if (change !== 'pdfIndex' && pending.size === 1 && pending.has('pdfIndex')) {
    clearTimeout(timer);
    timer = undefined;
  }
  pending.add(change);
  if (timer === undefined)
    timer = setTimeout(
      () =>
        void flush().catch((error) => {
          useLibraryStore.setState({ error: String(error) });
        }),
      change === 'pdfIndex' ? 250 : 32,
    );
}

export async function watchLibraryChanges(): Promise<() => void> {
  if (!library.watchChanges) return () => {};
  const stop = await library.watchChanges(receive);
  subscribed = true;
  return () => {
    stop();
    subscribed = false;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending.clear();
  };
}

/** Commands can await cache consistency before returning. The memory
 * adapter and a desktop without a listener use the same reconciliation. */
export function syncLibrary(...changes: LibraryChange[]) {
  for (const change of changes) pending.add(change);
  return flush();
}

export function invalidateAttachments() {
  if (!subscribed) attachmentsChanged();
}
