/**
 * The library as the UI sees it: courses, sections, tags, and the summaries for
 * the current view.
 *
 * This store is a *cache of reads*, never a source of truth. Mutations go
 * through `src/lib/commands/`, which shares the same commit events with the
 * desktop store. libraryChanges batches those events for the caches below.
 */
import { semanticSupplements } from '@/lib/search/semantic';
import { linkSearchResult } from '@/lib/perf';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { library } from '@/lib/adapters';
import type { NoteQuery, TaskQuery } from '@/lib/adapters';
import type {
  Course,
  Note,
  NoteSummary,
  NoteTemplate,
  PendingRecovery,
  SavedSearch,
  Section,
  Tag,
  Task,
  TaskNoteLink,
} from '@/lib/schema';

interface LibraryState {
  courses: Course[];
  /** Sections by course id; loaded lazily as courses are expanded. */
  sections: Record<string, Section[]>;
  tags: Tag[];
  savedSearches: SavedSearch[];
  templates: NoteTemplate[];
  notes: NoteSummary[];
  totalNotes: number;
  loadingMore: boolean;
  /** Unsaved editor state a crash left behind, waiting to be offered back. */
  pendingRecoveries: PendingRecovery[];
  loading: boolean;
  error: string | null;
  /** The query behind `notes`, remembered so anything that mutates a note can
   * refresh the list without knowing which view is on screen. */
  lastQuery: NoteQuery;
  /**
   * Every live task, not just the current filter's. The sidebar badge counts
   * what is overdue across the whole library while the Tasks view may be
   * showing one course, so a filtered cache would make the two disagree.
   */
  tasks: Task[];
  /**
   * The task half of Trash. Kept beside `tasks` rather than folded into it so
   * every consumer that means "the workload" keeps meaning that without having
   * to filter, and the Trash view still has something to show.
   */
  trashedTasks: Task[];
  taskNoteLinks: TaskNoteLink[];
  /** The query behind the Tasks view, remembered the way `lastQuery` is. */
  lastTaskQuery: TaskQuery;

  /** Load everything the sidebar needs. Called once at startup. */
  bootstrap(): Promise<void>;
  refreshCourses(): Promise<void>;
  refreshSections(courseId: string): Promise<void>;
  refreshTags(): Promise<void>;
  refreshSavedSearches(): Promise<void>;
  refreshTemplates(): Promise<void>;
  refreshPendingRecoveries(): Promise<void>;
  /** Re-read every task and link. Called after any task write. */
  refreshTasks(): Promise<void>;
  refreshTask(id: string): Promise<void>;
  refreshTaskLinks(): Promise<void>;
  /** Run a note query and remember it as the current view. */
  refreshNotes(
    query: NoteQuery,
    preservePages?: boolean,
    searchView?: object,
  ): Promise<void>;
  previewNote(note: Note): void;
  appendNotes(): Promise<void>;
  /** Re-run the last query. Used after any write, so the list never shows a
   * stale title or snippet. */
  refreshCurrentView(): Promise<void>;
}

const DEFAULT_QUERY: NoteQuery = { scope: 'live', sort: 'updated', limit: 200 };
const DEFAULT_TASK_QUERY: TaskQuery = { scope: 'live', sort: 'due' };
const TRASHED_TASK_QUERY: TaskQuery = { scope: 'trashed', sort: 'due' };
let noteQueryGeneration = 0;
let interactiveSearch = false;

// Only append after the last text page so SQL offsets and keyboard paging
// continue to refer to text hits. A newer view invalidates the whole request.
async function appendSemantic(generation: number) {
  const { lastQuery, notes, totalNotes } = useLibraryStore.getState();
  if (!interactiveSearch || notes.length < totalNotes) return;
  const extra = await semanticSupplements(lastQuery, notes);
  if (!extra.length || generation !== noteQueryGeneration) return;
  const combined = [...useLibraryStore.getState().notes, ...extra];
  useLibraryStore.setState({ notes: combined, totalNotes: combined.length });
}

let pendingView: {
  query: NoteQuery;
  preservePages: boolean;
  searchView?: object;
} | null = null;

// A lazy read or startup load can finish after a commit has already refreshed it.
const reads = new Map<string, symbol>();
async function refresh<T>(
  key: string,
  read: () => Promise<T>,
  publish: (value: T) => void,
) {
  const token = Symbol();
  reads.set(key, token);
  try {
    const value = await read();
    if (reads.get(key) === token) publish(value);
  } finally {
    if (reads.get(key) === token) reads.delete(key);
  }
}

/** View exports rerun the SQL query. Include meaning matches only when
 * explicitly selected, since their availability depends on the local model. */
export function textResultCount({ notes, totalNotes }: LibraryState) {
  const firstExtra = notes.findIndex((note) => note.semanticBlock !== undefined);
  return firstExtra < 0 ? totalNotes : firstExtra;
}

export function currentNoteQuery() {
  return pendingView?.query ?? useLibraryStore.getState().lastQuery;
}

export function loadedSectionCourses() {
  const ids = new Set(Object.keys(useLibraryStore.getState().sections));
  for (const key of reads.keys()) {
    if (key.startsWith('sections:')) ids.add(key.slice('sections:'.length));
  }
  return ids;
}

export const useLibraryStore = create<LibraryState>()(
  immer((set, get) => ({
    courses: [],
    sections: {},
    tags: [],
    savedSearches: [],
    templates: [],
    notes: [],
    totalNotes: 0,
    loadingMore: false,
    pendingRecoveries: [],
    loading: false,
    error: null,
    lastQuery: DEFAULT_QUERY,
    tasks: [],
    trashedTasks: [],
    taskNoteLinks: [],
    lastTaskQuery: DEFAULT_TASK_QUERY,

    async bootstrap() {
      set((state) => {
        state.loading = true;
        state.error = null;
      });
      try {
        await library.init();
        await Promise.all([
          get().refreshCourses(),
          get().refreshTags(),
          get().refreshSavedSearches(),
          get().refreshTemplates(),
          get().refreshPendingRecoveries(),
          get().refreshTasks(),
        ]);
        await get().refreshNotes(DEFAULT_QUERY);
      } catch (error) {
        set((state) => {
          state.error = error instanceof Error ? error.message : String(error);
        });
      } finally {
        set((state) => {
          state.loading = false;
        });
      }
    },

    async refreshCourses() {
      await refresh(
        'courses',
        () => library.listCourses(),
        (value) => {
          set((state) => {
            state.courses = value;
          });
        },
      );
    },

    async refreshSections(courseId) {
      await refresh(
        `sections:${courseId}`,
        () => library.listSections(courseId),
        (value) => {
          set((state) => {
            state.sections[courseId] = value;
          });
        },
      );
    },

    async refreshTags() {
      await refresh(
        'tags',
        () => library.listTags(),
        (value) => {
          set((state) => {
            state.tags = value;
          });
        },
      );
    },

    async refreshSavedSearches() {
      await refresh(
        'savedSearches',
        () => library.listSavedSearches(),
        (value) => {
          set((state) => {
            state.savedSearches = value;
          });
        },
      );
    },

    async refreshTemplates() {
      await refresh(
        'templates',
        () => library.listTemplates(),
        (value) => {
          set((state) => {
            state.templates = value;
          });
        },
      );
    },

    async refreshPendingRecoveries() {
      await refresh(
        'pendingRecoveries',
        () => library.pendingRecoveries(),
        (value) => {
          set((state) => {
            state.pendingRecoveries = value;
          });
        },
      );
    },

    async refreshTask(id) {
      // A patch cannot replace a full startup read that is still in flight.
      if (reads.has('tasks')) return get().refreshTasks();
      const updated = await library.getTask(id);
      const key = updated?.trashedAt ? 'trashedTasks' : 'tasks';
      const index = get()[key].findIndex((row) => row.id === id);
      const old = get()[key][index];
      // SQLite owns due-date ordering and ties. Preserve every other row's
      // identity for a title, reminder, status, tag or details edit.
      if (
        !updated ||
        !old ||
        old.dueAt !== updated.dueAt ||
        old.order !== updated.order
      ) {
        return get().refreshTasks();
      }
      set((state) => {
        state[key][index] = updated;
      });
    },

    async refreshTaskLinks() {
      await refresh(
        'taskNoteLinks',
        () => library.listTaskNoteLinks(),
        (value) => {
          set((state) => {
            state.taskNoteLinks = value;
          });
        },
      );
    },

    async refreshTasks() {
      await Promise.all([
        refresh(
          'tasks',
          () =>
            Promise.all([
              library.listTasks(DEFAULT_TASK_QUERY),
              library.listTasks(TRASHED_TASK_QUERY),
            ]),
          ([tasks, trashedTasks]) => {
            set((state) => {
              state.tasks = tasks;
              state.trashedTasks = trashedTasks;
            });
          },
        ),
        get().refreshTaskLinks(),
      ]);
    },

    previewNote(note) {
      // Only patch the visible row after the write succeeds. The query owns
      // membership, ordering and snippets (including PDF matches).
      set((state) => {
        const row = state.notes.find((entry) => entry.id === note.id);
        if (row)
          Object.assign(row, {
            title: note.title,
            pinned: note.pinned,
            updatedAt: note.updatedAt,
            tagIds: note.tagIds,
            courseId: note.courseId,
            sectionId: note.sectionId,
          });
      });
    },

    async refreshNotes(query, preservePages = false, searchView) {
      const generation = ++noteQueryGeneration;
      const normalized = { ...query, offset: 0 };
      interactiveSearch =
        !!searchView ||
        (interactiveSearch && query === (pendingView?.query ?? get().lastQuery));
      pendingView = { query: normalized, preservePages, searchView };
      try {
        const [notes, totalNotes] = await Promise.all([
          library.queryNotes(
            preservePages
              ? { ...normalized, limit: Math.max(query.limit ?? 200, get().notes.length) }
              : normalized,
          ),
          library.countNotes(normalized),
        ]);
        if (generation !== noteQueryGeneration) return;
        if (searchView) linkSearchResult(searchView, normalized);
        set((state) => {
          state.loadingMore = false;
          state.notes = notes;
          state.totalNotes = totalNotes;
          state.lastQuery = normalized;
        });
        void appendSemantic(generation);
      } finally {
        if (generation === noteQueryGeneration) pendingView = null;
      }
    },

    async appendNotes() {
      const generation = noteQueryGeneration;
      const { notes, totalNotes, lastQuery, loadingMore } = get();
      if (pendingView || loadingMore || notes.length >= totalNotes) return;
      set((state) => {
        state.loadingMore = true;
      });
      try {
        const page = await library.queryNotes({ ...lastQuery, offset: notes.length });
        if (generation !== noteQueryGeneration) return;
        set((state) => {
          const seen = new Set(state.notes.map((note) => note.id));
          state.notes.push(...page.filter((note) => !seen.has(note.id)));
        });
        void appendSemantic(generation);
      } finally {
        if (generation === noteQueryGeneration) {
          set((state) => {
            state.loadingMore = false;
          });
        }
      }
    },

    async refreshCurrentView() {
      // Preserve the loaded pages across autosave without changing the page size.
      // An autosave or PDF backfill may finish while another view is opening.
      await get().refreshNotes(
        pendingView?.query ?? get().lastQuery,
        pendingView?.preservePages ?? true,
        pendingView?.searchView,
      );
    },
  })),
);
