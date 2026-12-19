/** Chrome state: which panes are open, what is selected, what the user is
 * looking at. Nothing here is persisted to the library — it is window state,
 * and it is deliberately kept out of `libraryStore` so a re-query never
 * disturbs the user's layout. */
import { startSearch } from '@/lib/perf';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import type { RewriteMode } from '@/lib/ai';
import type { DocumentImportSource } from '@/lib/import/documentImport';
import type { Attachment } from '@/lib/schema';

export interface PdfReadingRequest {
  attachment: Attachment;
  page: number;
  annotationId?: string;
}

/** A PDF page docked beside a note, in the inspector's place (plan §4 item 6).
 * It belongs to that note: it shows only while the note is the open one. */
export interface SlideView {
  noteId: string;
  attachmentId: string;
  page: number;
  /** `null` until the file has been opened, so nothing can turn past the end. */
  pages: number | null;
}

/** What the note list is currently showing. */
export type ViewKind =
  | { kind: 'all' }
  | { kind: 'inbox' }
  | { kind: 'recents' }
  | { kind: 'pinned' }
  | { kind: 'archived' }
  | { kind: 'trash' }
  | { kind: 'course'; courseId: string; sectionId?: string }
  | { kind: 'tag'; tagId: string }
  | { kind: 'savedSearch'; savedSearchId: string }
  | { kind: 'search'; query: string }
  /**
   * The one view that is not a note query. The list column shows tasks and the
   * centre column shows the selected task, so `viewToQuery` never runs for it —
   * see the explicit case there, which exists to say so out loud.
   */
  | { kind: 'tasks'; courseId?: string };

export type InspectorTab =
  'info' | 'tags' | 'versions' | 'links' | 'tasks' | 'ai' | 'review';

/** Settings sections. Future sections stay addressable while their panes are
 * placeholders, so commands and navigation do not change shape between phases. */
export type SettingsTab =
  | 'general'
  | 'appearance'
  | 'editor'
  | 'completion'
  | 'abbreviations'
  | 'speech'
  | 'recording'
  | 'graph'
  | 'dataStorage'
  | 'aiProviders'
  | 'backups'
  | 'agent'
  | 'about';

/** Pane visibility as it stood when concentration mode was entered, so leaving
 * puts the window back rather than dropping the user into a bare shell. */
interface PaneLayout {
  sidebar: boolean;
  noteList: boolean;
  inspector: boolean;
  slides: SlideView | null;
}

/** What the task dialog was opened from. `taskId` set means "edit"; absent
 * means "new", and the rest of the fields seed the form. */
export interface TaskDraft {
  taskId?: string;
  parentId?: string;
  courseId?: string;
  noteIds?: string[];
  /** Seeds the title field — the passage a task was made from. */
  title?: string;
}

/** A sitting at the desk. `startWords` is the note's word count on entry, so
 * the status bar can report what *this* session produced rather than how long
 * the note is. */
export interface FocusSession {
  startedAt: number;
  startWords: number;
}

/** Whether a slide is on screen. Not merely open: it belongs to one note, and
 * stays where it was while the student looks at another, or at their tasks. */
export function slidesShowing(
  state: Pick<UiState, 'slides' | 'view' | 'trashTab' | 'selectedNoteId'>,
): boolean {
  const tasks =
    state.view.kind === 'tasks' ||
    (state.view.kind === 'trash' && state.trashTab === 'tasks');
  return !tasks && !!state.slides && state.slides.noteId === state.selectedNoteId;
}

interface UiState {
  view: ViewKind;
  selectedNoteId: string | null;
  passage: { noteId: string; index: number } | null;
  /**
   * The notes a bulk action applies to.
   *
   * Authoritative whenever it is non-empty; `selectedNoteId` then means only
   * "the note the editor is showing", which may or may not be a member — you
   * can command-click the open note out of a selection, and pretending
   * otherwise would put a note into a merge the student had just removed.
   * Empty means "there is no bulk selection", and every consumer falls back to
   * `selectedNoteId`, which is why a selection shrinking to one collapses to
   * empty rather than to a list of one.
   */
  multiSelection: string[];
  sidebarVisible: boolean;
  noteListVisible: boolean;
  inspectorVisible: boolean;
  /** Long-form navigation is opt-in so headings do not turn an ordinary note
   * into a manuscript workspace unless the writer asks for it. */
  documentMapVisible: boolean;
  inspectorTab: InspectorTab;
  focusMode: boolean;
  /** What to put back on the way out. Null whenever focus mode is off. */
  focusRestore: PaneLayout | null;
  focusSession: FocusSession | null;
  /** Title bar and status bar are pulled back on screen while this is set —
   * the pointer is at a window edge, or chrome holds focus. */
  chromeRevealed: boolean;
  commandPaletteOpen: boolean;
  quickSwitcherOpen: boolean;
  templatePickerOpen: boolean;
  exportOpen: boolean;
  mergeOpen: boolean;
  documentImportSource: DocumentImportSource | null;
  /** The import-from-another-app dialog (Markdown folder, Obsidian, Notion). */
  sourceImportOpen: boolean;
  /** The welcome screen: asked how to begin on a first launch over an empty
   * library (plan §20 item 2), or reopened from Help as a tour. */
  welcome: 'firstRun' | 'revisit' | null;
  helpOpen: boolean;
  /** Tasks to an `.ics` file, and an `.ics` file to tasks (plan §19). */
  calendarExportOpen: boolean;
  calendarImportOpen: boolean;
  aiRewriteOpen: boolean;
  /** The mode the rewrite dialog should open in, when something opened it on
   * the student's behalf. Import sets `'study'` here; the dialog reads it once
   * and clears it, so reopening by hand goes back to the safe default rather
   * than inheriting a mode nobody chose this time. */
  pendingRewriteMode: RewriteMode | null;
  aiSynthesisOpen: boolean;
  /**
   * Notes handed to an AI dialog by a surface that is not the note list — the
   * graph view's "with its linked notes". Null means the usual answer: the
   * multi-selection, or the open note. Cleared when the dialog closes.
   */
  aiSources: { noteIds: string[]; titles: string[] } | null;
  /** A task written for the agent by another surface, waiting to be picked up
   * by its composer. The student still reviews the plan and starts the run. */
  agentDraft: string | null;
  /** Mind map or diagram — the dialog remembers which was chosen last. */
  aiVisualizeOpen: boolean;
  aiFlashcardsOpen: boolean;
  aiPodcastOpen: boolean;
  /** The recording whose transcribe popover is open in the player (plan §10.3). */
  transcribeTarget: { noteId: string; attachmentId: string } | null;
  /** The recording whose review popover is open in the player (plan §4). */
  reviewTarget: { noteId: string; attachmentId: string } | null;
  /** A deep link from an agent run to the exact before-version it created. */
  requestedSnapshotId: string | null;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  /** True when About was opened by the "i" beside a model name rather than by
   * someone browsing Settings. About folds the AI Act notice away by default;
   * arriving through the disclosure is the one case where that notice is the
   * whole reason the page opened, so it must arrive unfolded. */
  aiNoticeRequested: boolean;
  searchQuery: string;
  searchScope: 'all' | 'course';
  searchCourseId: string | null;
  /** Set while an MCP agent is acting on the library, so the UI can show it. */
  agentBusy: boolean;
  pdfReading: PdfReadingRequest | null;
  slides: SlideView | null;
  /** Where each deck was left, and which one each note showed last. For as long
   * as the window is open: a lecture is over by the next launch. */
  slidePages: Record<string, number>;
  lastSlides: Record<string, string>;
  /** Which task the Tasks view's detail pane is showing. */
  selectedTaskId: string | null;
  /**
   * Which half of Trash is on screen. Trash holds notes and tasks, and they do
   * not share a row shape, so the column shows one at a time rather than
   * pretending they are one list.
   */
  trashTab: 'notes' | 'tasks';
  /**
   * The task dialog's request, or `null` when it is closed. A draft carries
   * what the dialog was opened *from* — a course row, a parent task, the note
   * on screen — so "new task for this note" needs no second step.
   */
  taskDraft: TaskDraft | null;
  /** Open while the editor is choosing a task to mention inline. */
  taskPickerOpen: boolean;
  /** Open while the editor is searching Wikipedia for an article to link or
   * keep. Chrome-level state rather than editor state, because the menu bar
   * opens it and the menu bar does not know about the editor. */
  wikipediaOpen: boolean;
  /**
   * The word the definition dialog is looking up, with the passage it came
   * from, or `null` when it is closed.
   *
   * The payload travels with the open flag because only the editor knows what
   * the caret was in, and by the time the dialog is on screen the student may
   * have clicked elsewhere. Reading the selection when the dialog renders would
   * define whatever the note happens to be showing then.
   */
  defineRequest: { term: string; context: string } | null;
  /**
   * The task the breakdown dialog is planning, or `null` when it is closed.
   * It carries its own id rather than reading `selectedTaskId`, so a plan
   * cannot land on a different task than the one it was asked about.
   */
  taskBreakdownFor: string | null;
  /** The month view of every dated task. */
  taskCalendarOpen: boolean;
  /** The full-window library graph. */
  graphOpen: boolean;
  /**
   * The course whose vocabulary dialog is open, or `null`. `review` opens it
   * on the AI review rather than the word list, for the AI menu's entry.
   */
  vocabularyRequest: { courseId: string; review: boolean } | null;
  /**
   * A one-line confirmation in the status bar — "Added to the course
   * vocabulary" — for commands that change nothing visible in the note.
   * Cleared on a timer by `showStatusNotice`.
   */
  statusNotice: string | null;

  setView(view: ViewKind): void;
  selectNote(noteId: string | null): void;
  setMultiSelection(noteIds: string[]): void;
  toggleInMultiSelection(noteId: string): void;
  clearMultiSelection(): void;
  toggleSidebar(): void;
  toggleNoteList(): void;
  toggleInspector(): void;
  toggleDocumentMap(): void;
  setInspectorTab(tab: InspectorTab): void;
  setFocusMode(on: boolean, startWords?: number): void;
  toggleFocusMode(startWords?: number): void;
  setChromeRevealed(on: boolean): void;
  setCommandPaletteOpen(open: boolean): void;
  setQuickSwitcherOpen(open: boolean): void;
  setTemplatePickerOpen(open: boolean): void;
  setExportOpen(open: boolean): void;
  setMergeOpen(open: boolean): void;
  setSourceImportOpen(open: boolean): void;
  setWelcome(welcome: 'firstRun' | 'revisit' | null): void;
  setHelpOpen(open: boolean): void;
  setCalendarExportOpen(open: boolean): void;
  setCalendarImportOpen(open: boolean): void;
  setDocumentImportSource(source: DocumentImportSource | null): void;
  setAiRewriteOpen(open: boolean): void;
  setPendingRewriteMode(mode: RewriteMode | null): void;
  setAiSynthesisOpen(open: boolean): void;
  setAiSources(sources: { noteIds: string[]; titles: string[] } | null): void;
  setAgentDraft(draft: string | null): void;
  setAiVisualizeOpen(open: boolean): void;
  setAiFlashcardsOpen(open: boolean): void;
  setAiPodcastOpen(open: boolean): void;
  setTranscribeTarget(target: { noteId: string; attachmentId: string } | null): void;
  setReviewTarget(target: { noteId: string; attachmentId: string } | null): void;
  requestVersionSnapshot(snapshotId: string | null): void;
  setSettingsOpen(open: boolean): void;
  setSettingsTab(tab: SettingsTab): void;
  requestAiNotice(): void;
  setSearchQuery(query: string): void;
  setSearchScope(scope: 'all' | 'course'): void;
  setAgentBusy(busy: boolean): void;
  openPdfReader(attachment: Attachment, page?: number, annotationId?: string): void;
  closePdfReader(): void;
  /** Without a page, where this deck was left. */
  openSlides(attachment: Pick<Attachment, 'id' | 'noteId'>, page?: number): void;
  turnSlide(page: number): void;
  setSlideCount(attachmentId: string, pages: number): void;
  closeSlides(): void;
  selectTask(taskId: string | null): void;
  setTrashTab(tab: 'notes' | 'tasks'): void;
  /** Open the Tasks view, optionally scoped to a course, on a given task. */
  openTasksView(options?: { courseId?: string; taskId?: string }): void;
  openTaskDialog(draft?: TaskDraft): void;
  closeTaskDialog(): void;
  openTaskPicker(): void;
  closeTaskPicker(): void;
  openWikipedia(): void;
  closeWikipedia(): void;
  openDefine(request: { term: string; context: string }): void;
  closeDefine(): void;
  openTaskBreakdown(taskId: string): void;
  closeTaskBreakdown(): void;
  setTaskCalendarOpen(open: boolean): void;
  setGraphOpen(open: boolean): void;
  openVocabulary(courseId: string, review?: boolean): void;
  closeVocabulary(): void;
  showStatusNotice(message: string): void;
}

/**
 * Is something modal on screen?
 *
 * Two callers need this and must agree: chrome cannot retreat while the command
 * palette is putting focus in the title bar's field, and Escape belongs to
 * whatever is open before it belongs to concentration mode.
 */
export function isOverlayOpen(state: UiState): boolean {
  return (
    state.commandPaletteOpen ||
    state.quickSwitcherOpen ||
    state.templatePickerOpen ||
    state.exportOpen ||
    state.mergeOpen ||
    state.documentImportSource !== null ||
    state.sourceImportOpen ||
    state.welcome !== null ||
    state.helpOpen ||
    state.calendarExportOpen ||
    state.calendarImportOpen ||
    state.settingsOpen ||
    state.aiRewriteOpen ||
    state.aiSynthesisOpen ||
    state.aiVisualizeOpen ||
    state.aiFlashcardsOpen ||
    state.aiPodcastOpen ||
    state.transcribeTarget !== null ||
    state.reviewTarget !== null ||
    state.taskDraft !== null ||
    state.taskPickerOpen ||
    state.wikipediaOpen ||
    state.defineRequest !== null ||
    state.taskBreakdownFor !== null ||
    state.taskCalendarOpen ||
    state.graphOpen ||
    state.vocabularyRequest !== null
  );
}

/**
 * Which notes an action aimed at one row should really touch.
 *
 * Right-clicking or dragging a row that is part of a selection means the
 * selection; doing it to a row outside one means that row alone, and must not
 * silently act on the eleven notes highlighted elsewhere in the list.
 */
export function selectionFor(noteId: string): string[] {
  const { multiSelection } = useUiStore.getState();
  return multiSelection.includes(noteId) ? multiSelection : [noteId];
}

/** Long enough to read at a glance, short enough not to linger over the
 * save state it replaces. */
const STATUS_NOTICE_MS = 3_500;
let statusNoticeTimer: ReturnType<typeof setTimeout> | undefined;

export const useUiStore = create<UiState>()(
  immer((set, get) => ({
    view: { kind: 'all' },
    selectedNoteId: null,
    passage: null,
    multiSelection: [],
    selectedTaskId: null,
    trashTab: 'notes',
    taskDraft: null,
    taskPickerOpen: false,
    wikipediaOpen: false,
    defineRequest: null,
    taskBreakdownFor: null,
    taskCalendarOpen: false,
    graphOpen: false,
    vocabularyRequest: null,
    statusNotice: null,
    sidebarVisible: true,
    noteListVisible: true,
    inspectorVisible: false,
    documentMapVisible: false,
    inspectorTab: 'info',
    focusMode: false,
    focusRestore: null,
    focusSession: null,
    chromeRevealed: false,
    commandPaletteOpen: false,
    quickSwitcherOpen: false,
    templatePickerOpen: false,
    exportOpen: false,
    mergeOpen: false,
    documentImportSource: null,
    sourceImportOpen: false,
    welcome: null,
    helpOpen: false,
    calendarExportOpen: false,
    calendarImportOpen: false,
    aiRewriteOpen: false,
    pendingRewriteMode: null,
    aiSynthesisOpen: false,
    aiSources: null,
    agentDraft: null,
    aiVisualizeOpen: false,
    aiFlashcardsOpen: false,
    aiPodcastOpen: false,
    transcribeTarget: null,
    reviewTarget: null,
    requestedSnapshotId: null,
    settingsOpen: false,
    settingsTab: 'general',
    aiNoticeRequested: false,
    searchQuery: '',
    searchScope: 'all',
    searchCourseId: null,
    agentBusy: false,
    pdfReading: null,
    slides: null,
    slidePages: {},
    lastSlides: {},

    setView(view) {
      set((state) => {
        state.view = view;
        state.multiSelection = [];
        // Leaving the Tasks view drops the detail pane's subject; coming back
        // should land on the list rather than on whatever was open last week.
        // Trash is the other view that can put a task in that pane.
        if (view.kind !== 'tasks' && view.kind !== 'trash') state.selectedTaskId = null;
      });
    },

    // Every caller means "put the student in front of this one note" — the
    // palette, a wiki-link, the note a synthesis just produced. None of them
    // means "and keep the eleven notes that were selected a moment ago", so
    // focusing a note ends the bulk selection.
    selectNote(noteId) {
      set((state) => {
        if (state.pdfReading?.attachment.noteId !== noteId) state.pdfReading = null;
        state.passage = null;
        state.selectedNoteId = noteId;
        state.multiSelection = [];
      });
    },

    selectTask(taskId) {
      set((state) => {
        state.selectedTaskId = taskId;
      });
    },

    setTrashTab(tab) {
      set((state) => {
        state.trashTab = tab;
        // The two halves feed different panes; carrying a task selection into
        // the notes half would leave the detail pane showing a stale subject.
        state.selectedTaskId = null;
      });
    },

    openTasksView(options = {}) {
      set((state) => {
        state.view = { kind: 'tasks', courseId: options.courseId };
        state.multiSelection = [];
        if (options.taskId !== undefined) state.selectedTaskId = options.taskId;
      });
    },

    openTaskDialog(draft = {}) {
      set((state) => {
        state.taskDraft = draft;
      });
    },

    closeTaskDialog() {
      set((state) => {
        state.taskDraft = null;
      });
    },

    openTaskPicker() {
      set((state) => {
        state.taskPickerOpen = true;
      });
    },

    closeTaskPicker() {
      set((state) => {
        state.taskPickerOpen = false;
      });
    },

    openWikipedia() {
      set((state) => {
        state.wikipediaOpen = true;
      });
    },

    closeWikipedia() {
      set((state) => {
        state.wikipediaOpen = false;
      });
    },

    openDefine(request) {
      set((state) => {
        state.defineRequest = request;
      });
    },

    closeDefine() {
      set((state) => {
        state.defineRequest = null;
      });
    },

    openVocabulary(courseId, review = false) {
      set((state) => {
        state.vocabularyRequest = { courseId, review };
      });
    },

    closeVocabulary() {
      set((state) => {
        state.vocabularyRequest = null;
      });
    },

    showStatusNotice(message) {
      set((state) => {
        state.statusNotice = message;
      });
      clearTimeout(statusNoticeTimer);
      statusNoticeTimer = setTimeout(() => {
        // Only the notice this call raised: a newer one keeps its own time.
        if (get().statusNotice === message) {
          set((state) => {
            state.statusNotice = null;
          });
        }
      }, STATUS_NOTICE_MS);
    },

    openTaskBreakdown(taskId) {
      set((state) => {
        state.taskBreakdownFor = taskId;
      });
    },

    closeTaskBreakdown() {
      set((state) => {
        state.taskBreakdownFor = null;
      });
    },

    setTaskCalendarOpen(open) {
      set((state) => {
        state.taskCalendarOpen = open;
      });
    },

    setGraphOpen(open) {
      set((state) => {
        state.graphOpen = open;
      });
    },

    openPdfReader(attachment, page = 1, annotationId) {
      set((state) => {
        // The reader covers the window, the way every other attachment preview
        // does, so it leaves the panes behind it exactly as it found them.
        state.pdfReading = {
          attachment,
          page: Math.max(1, Math.floor(page)),
          annotationId,
        };
      });
    },

    closePdfReader() {
      set((state) => {
        state.pdfReading = null;
      });
    },

    openSlides(attachment, page) {
      set((state) => {
        const at = Math.max(1, Math.floor(page ?? state.slidePages[attachment.id] ?? 1));
        const pages =
          state.slides?.attachmentId === attachment.id ? state.slides.pages : null;
        state.slides = {
          noteId: attachment.noteId,
          attachmentId: attachment.id,
          page: pages ? Math.min(at, pages) : at,
          pages,
        };
        state.slidePages[attachment.id] = state.slides.page;
        state.lastSlides[attachment.noteId] = attachment.id;
      });
    },

    turnSlide(page) {
      set((state) => {
        if (!state.slides?.pages || !Number.isFinite(page)) return;
        state.slides.page = Math.min(state.slides.pages, Math.max(1, Math.floor(page)));
        state.slidePages[state.slides.attachmentId] = state.slides.page;
      });
    },

    setSlideCount(attachmentId, pages) {
      set((state) => {
        if (state.slides?.attachmentId !== attachmentId) return;
        state.slides.pages = pages;
        state.slides.page = Math.min(state.slides.page, Math.max(1, pages));
        state.slidePages[attachmentId] = state.slides.page;
      });
    },

    closeSlides() {
      set((state) => {
        state.slides = null;
      });
    },

    setMultiSelection(noteIds) {
      set((state) => {
        state.multiSelection = noteIds.length > 1 ? [...new Set(noteIds)] : [];
      });
    },

    toggleInMultiSelection(noteId) {
      set((state) => {
        // The open note is the implicit first member: command-clicking a second
        // note means "this one as well as the one I am reading", and seeding
        // only the clicked note would quietly drop it from the action.
        const current = state.multiSelection.length
          ? state.multiSelection
          : state.selectedNoteId
            ? [state.selectedNoteId]
            : [];
        const next = current.includes(noteId)
          ? current.filter((id) => id !== noteId)
          : [...current, noteId];
        state.multiSelection = next.length > 1 ? next : [];
      });
    },

    clearMultiSelection() {
      set((state) => {
        state.multiSelection = [];
      });
    },

    toggleSidebar() {
      set((state) => {
        state.sidebarVisible = !state.sidebarVisible;
      });
    },

    toggleNoteList() {
      set((state) => {
        state.noteListVisible = !state.noteListVisible;
      });
    },

    toggleInspector() {
      set((state) => {
        // With slides over it, asking for the inspector means showing it.
        const covered = slidesShowing(state);
        state.inspectorVisible = covered || !state.inspectorVisible;
        if (covered) state.slides = null;
      });
    },

    toggleDocumentMap() {
      set((state) => {
        state.documentMapVisible = !state.documentMapVisible;
      });
    },

    setInspectorTab(tab) {
      set((state) => {
        state.inspectorTab = tab;
        state.inspectorVisible = true;
        // They share the place, and a tab was just asked for.
        if (slidesShowing(state)) state.slides = null;
      });
    },

    /**
     * Entering records the layout and clears it; leaving puts it back.
     *
     * The panes are *not* locked shut while the mode is on — toggling the
     * sidebar inside concentration mode peeks it and toggles it away again,
     * which is what keeps the rest of the app reachable without a mode change.
     * That is also why the recorded layout wins on exit rather than whatever
     * happens to be peeked at that moment.
     */
    setFocusMode(on, startWords = 0) {
      set((state) => {
        if (state.focusMode === on) return;
        state.focusMode = on;
        state.chromeRevealed = false;
        if (on) {
          state.focusRestore = {
            sidebar: state.sidebarVisible,
            noteList: state.noteListVisible,
            inspector: state.inspectorVisible,
            slides: state.slides ? { ...state.slides } : null,
          };
          state.focusSession = { startedAt: Date.now(), startWords };
          state.sidebarVisible = false;
          state.noteListVisible = false;
          state.inspectorVisible = false;
          state.slides = null;
          return;
        }
        const restore = state.focusRestore;
        if (restore) {
          state.sidebarVisible = restore.sidebar;
          state.noteListVisible = restore.noteList;
          state.inspectorVisible = restore.inspector;
          state.slides = restore.slides;
        }
        state.focusRestore = null;
        state.focusSession = null;
      });
    },

    toggleFocusMode(startWords = 0) {
      get().setFocusMode(!get().focusMode, startWords);
    },

    setChromeRevealed(on) {
      set((state) => {
        state.chromeRevealed = on;
      });
    },

    setCommandPaletteOpen(open) {
      set((state) => {
        state.commandPaletteOpen = open;
      });
    },

    setQuickSwitcherOpen(open) {
      set((state) => {
        state.quickSwitcherOpen = open;
      });
    },

    setTemplatePickerOpen(open) {
      set((state) => {
        state.templatePickerOpen = open;
      });
    },

    setExportOpen(open) {
      set((state) => {
        state.exportOpen = open;
      });
    },

    setMergeOpen(open) {
      set((state) => {
        state.mergeOpen = open;
      });
    },

    setSourceImportOpen(open) {
      set((state) => {
        state.sourceImportOpen = open;
      });
    },

    setWelcome(welcome) {
      set((state) => {
        state.welcome = welcome;
      });
    },

    setHelpOpen(open) {
      set((state) => {
        state.helpOpen = open;
      });
    },

    setCalendarExportOpen(open) {
      set((state) => {
        state.calendarExportOpen = open;
      });
    },

    setCalendarImportOpen(open) {
      set((state) => {
        state.calendarImportOpen = open;
      });
    },

    setDocumentImportSource(source) {
      set((state) => {
        state.documentImportSource = source;
      });
    },

    setAiRewriteOpen(open) {
      set((state) => {
        state.aiRewriteOpen = open;
      });
    },

    setPendingRewriteMode(mode) {
      set((state) => {
        state.pendingRewriteMode = mode;
      });
    },

    setAiSynthesisOpen(open) {
      set((state) => {
        state.aiSynthesisOpen = open;
        if (!open) state.aiSources = null;
      });
    },

    setAiSources(sources) {
      set((state) => {
        state.aiSources = sources;
      });
    },

    setAgentDraft(draft) {
      set((state) => {
        state.agentDraft = draft;
      });
    },

    setAiVisualizeOpen(open) {
      set((state) => {
        state.aiVisualizeOpen = open;
      });
    },

    setAiFlashcardsOpen(open) {
      set((state) => {
        state.aiFlashcardsOpen = open;
      });
    },

    setAiPodcastOpen(open) {
      set((state) => {
        state.aiPodcastOpen = open;
      });
    },

    setReviewTarget(target) {
      set((state) => {
        state.reviewTarget = target;
      });
    },

    setTranscribeTarget(target) {
      set((state) => {
        state.transcribeTarget = target;
      });
    },

    requestVersionSnapshot(snapshotId) {
      set((state) => {
        state.requestedSnapshotId = snapshotId;
      });
    },

    setSettingsOpen(open) {
      set((state) => {
        state.settingsOpen = open;
        // Closing spends the request: reopening Settings by the gear is
        // browsing, not asking for the notice again.
        if (!open) state.aiNoticeRequested = false;
      });
    },

    setSettingsTab(tab) {
      set((state) => {
        state.settingsTab = tab;
        if (tab !== 'about') state.aiNoticeRequested = false;
      });
    },

    requestAiNotice() {
      set((state) => {
        state.settingsTab = 'about';
        state.aiNoticeRequested = true;
      });
    },

    setSearchQuery(query) {
      set((state) => {
        if (query.trim() && state.view.kind === 'course') {
          state.searchCourseId = state.view.courseId;
        }
        state.searchQuery = query;
        if (query.trim()) {
          const view = { kind: 'search' as const, query };
          startSearch(view);
          state.view = view;
        } else if (state.view.kind === 'search') {
          state.view = state.searchCourseId
            ? { kind: 'course', courseId: state.searchCourseId }
            : { kind: 'all' };
        }
      });
    },

    setSearchScope(scope) {
      set((state) => {
        state.searchScope = scope;
      });
    },

    setAgentBusy(busy) {
      set((state) => {
        state.agentBusy = busy;
      });
    },
  })),
);
