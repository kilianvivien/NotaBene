import { lazy, Suspense, useEffect } from 'react';
import { TitleBar } from './shell/TitleBar';
import { Sidebar } from './shell/Sidebar';
import { NoteList } from './shell/NoteList';
import { EditorPane } from './shell/EditorPane';
import { Inspector } from './shell/Inspector';
import { StatusBar } from './shell/StatusBar';
import { CommandPalette } from './shell/CommandPalette';
import { RecoveryPrompt } from './recovery/RecoveryPrompt';
import { onDemand } from './onDemand';
import { useAppCommands } from './useAppCommands';
import { watchLibraryChanges } from '@/lib/state/libraryChanges';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { rememberOpenNote, restoreLastOpenNote } from '@/lib/state/lastOpenNote';
import { useSettingsStore, watchSystemTheme } from '@/lib/state/settingsStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useUiStore } from '@/lib/state/uiStore';
import { checkCalendarFeedsCommand } from '@/lib/commands/calendarFeedCommands';
import { appWindow } from '@/lib/adapters';
import { measureNativeLaunch } from '@/lib/perf';
import i18n, { setLocale } from '@/lib/i18n';
import { CollapsiblePane } from './shell/CollapsiblePane';
import { useChromeRevealed } from './shell/useChromeReveal';
import { useWindowWidth } from './shell/useWindowWidth';
import { useFullscreenAttribute } from './shell/useFullscreen';
import { useReduceTransparencyAttribute } from './shell/useReduceTransparency';
import { ReadingControls } from './shell/ReadingControls';
import {
  collectAssetGarbageCommand,
  firstRunPendingCommand,
  purgeExpiredTrashCommand,
  runScheduledBackupCommand,
} from '@/lib/commands';
import { startAgentBridge } from '@/lib/mcp/agentBridge';
import { startReminderScheduler } from '@/lib/tasks/reminderScheduler';
import { startUpdateChecks } from '@/lib/updates/updateScheduler';
import { useMcpStore, watchMcpStatus } from '@/lib/state/mcpStore';
import { EditorConflictDialog } from './editor/EditorConflictDialog';
import { followLectureSlides } from '@/lib/slides/follow';
import { indexPdfsCommand } from '@/lib/commands/pdfIndexCommands';
import { useAttachmentStore } from '@/lib/state/attachmentStore';
import { useLibraryAccessStore } from '@/lib/state/libraryAccessStore';
import { TaskList } from './tasks/TaskList';
import { TrashedTaskList } from './tasks/TrashedTaskList';
import { TaskDetail } from './tasks/TaskDetail';
import { TaskDialog } from './tasks/TaskDialog';

// Opened on request, so loaded on request: none of these is on screen when the
// last note is.
const SettingsWindow = onDemand(
  (state) => state.settingsOpen,
  async () => (await import('./settings/SettingsWindow')).SettingsWindow,
);
const TemplatePicker = onDemand(
  (state) => state.templatePickerOpen,
  async () => (await import('./organization/TemplatePicker')).TemplatePicker,
);
const ExportDialog = onDemand(
  (state) => state.exportOpen,
  async () => (await import('./export/ExportDialog')).ExportDialog,
);
const MergeNotesDialog = onDemand(
  (state) => state.mergeOpen,
  async () => (await import('./shell/MergeNotesDialog')).MergeNotesDialog,
);
const CheckDialog = onDemand(
  (state) => state.aiRewriteOpen,
  async () => (await import('./ai/CheckDialog')).CheckDialog,
);
const CourseVocabularyDialog = onDemand(
  (state) => state.vocabularyRequest !== null,
  async () =>
    (await import('./vocabulary/CourseVocabularyDialog')).CourseVocabularyDialog,
);
const SynthesisDialog = onDemand(
  (state) => state.aiSynthesisOpen,
  async () => (await import('./ai/SynthesisDialog')).SynthesisDialog,
);
const VisualizeDialog = onDemand(
  (state) => state.aiVisualizeOpen,
  async () => (await import('./ai/VisualizeDialog')).VisualizeDialog,
);
const FlashcardsDialog = onDemand(
  (state) => state.aiFlashcardsOpen,
  async () => (await import('./ai/FlashcardsDialog')).FlashcardsDialog,
);
const PodcastDialog = onDemand(
  (state) => state.aiPodcastOpen,
  async () => (await import('./ai/PodcastDialog')).PodcastDialog,
);
const ImportDocumentDialog = onDemand(
  (state) => state.documentImportSource !== null,
  async () => (await import('./import/ImportDocumentDialog')).ImportDocumentDialog,
);
const ImportSourceDialog = onDemand(
  (state) => state.sourceImportOpen,
  async () => (await import('./import/ImportSourceDialog')).ImportSourceDialog,
);
const WelcomeScreen = onDemand(
  (state) => state.welcome !== null,
  async () => (await import('./onboarding/WelcomeScreen')).WelcomeScreen,
);
const HelpDialog = onDemand(
  (state) => state.helpOpen,
  async () => (await import('./help/HelpDialog')).HelpDialog,
);
const CalendarExportDialog = onDemand(
  (state) => state.calendarExportOpen,
  async () => (await import('./tasks/CalendarDialogs')).CalendarExportDialog,
);
const CalendarImportDialog = onDemand(
  (state) => state.calendarImportOpen,
  async () => (await import('./tasks/CalendarDialogs')).CalendarImportDialog,
);
const TaskCalendarDialog = onDemand(
  (state) => state.taskCalendarOpen,
  async () => (await import('./tasks/TaskCalendarDialog')).TaskCalendarDialog,
);
const TaskBreakdownDialog = onDemand(
  (state) => state.taskBreakdownFor !== null,
  async () => (await import('./tasks/TaskBreakdownDialog')).TaskBreakdownDialog,
);
const GraphView = lazy(async () => ({
  default: (await import('./graph/GraphView')).GraphView,
}));
const PdfReader = lazy(async () => ({
  default: (await import('@/editor/attachments/PdfReader')).PdfReader,
}));
const SlidePane = lazy(async () => ({
  default: (await import('./slides/SlidePane')).SlidePane,
}));

/** Pane widths live here rather than in each pane's class list, because the
 * collapse animation has to know them. Each pane still owns everything else
 * about its own layout. */
const SIDEBAR_WIDTH = 248;
const NOTE_LIST_WIDTH = 290;
const INSPECTOR_WIDTH = 296;
/** A slide is a landscape page: at the inspector's width it is a thumbnail. */
const SLIDES_WIDTH = { min: 280, max: 420 };
/** What the note keeps of a small window before the slide stops growing. */
const NOTE_ROOM = 460;

/** How often to ask whether a scheduled backup is due. Not how often one runs —
 * that is a day or a week, decided by the command itself. */
const BACKUP_HEARTBEAT_MS = 30 * 60 * 1000;
const LAUNCH_MAINTENANCE_IDLE_MS = 10_000;
const LIBRARY_ACCESS_POLL_MS = 15_000;

export function App() {
  useEffect(followLectureSlides, []);
  const bootstrap = useLibraryStore((state) => state.bootstrap);
  const loadSettings = useSettingsStore((state) => state.load);
  const refreshLibraryAccess = useLibraryAccessStore((state) => state.refresh);
  const locale = useSettingsStore((state) => state.settings.locale);
  const sidebarVisible = useUiStore((state) => state.sidebarVisible);
  const noteListVisible = useUiStore((state) => state.noteListVisible);
  const inspectorVisible = useUiStore((state) => state.inspectorVisible);
  const focusMode = useUiStore((state) => state.focusMode);
  const pdfReading = useUiStore((state) => state.pdfReading);
  const graphOpen = useUiStore((state) => state.graphOpen);
  // The views whose columns are not notes. The sidebar, inspector and status
  // bar are unchanged; only the middle two columns swap. Trash is one of them
  // half the time: the bin holds tasks as well as notes, and its task half puts
  // the same detail pane on screen so a binned task can be read before it is
  // restored.
  const showingTasks = useUiStore((state) => state.view.kind === 'tasks');
  const showingTrashedTasks = useUiStore(
    (state) => state.view.kind === 'trash' && state.trashTab === 'tasks',
  );
  const taskPane = showingTasks || showingTrashedTasks;
  // Window layout, but only for its own note: elsewhere the inspector is back.
  const openNoteId = useEditorStore((state) => state.note?.id);
  const slides = useUiStore((state) =>
    !taskPane && state.slides && state.slides.noteId === openNoteId ? state.slides : null,
  );
  const windowWidth = useWindowWidth();
  // At the 900px window minimum all four columns leave only 66px for
  // writing. Borrow the list's space while the inspector needs it. Hiding
  // the sidebar brings the list back without changing the saved layout.
  const rightOpen = inspectorVisible || slides !== null;
  const roomForList =
    windowWidth -
    (sidebarVisible ? SIDEBAR_WIDTH : 0) -
    (slides ? SLIDES_WIDTH.min : INSPECTOR_WIDTH);
  const showList =
    noteListVisible && (!rightOpen || roomForList >= NOTE_LIST_WIDTH + 300);
  const slidesWidth = Math.min(
    SLIDES_WIDTH.max,
    Math.max(
      SLIDES_WIDTH.min,
      windowWidth -
        (sidebarVisible ? SIDEBAR_WIDTH : 0) -
        (showList ? NOTE_LIST_WIDTH : 0) -
        NOTE_ROOM,
    ),
  );
  const chromeRevealed = useChromeRevealed();
  useFullscreenAttribute();
  useReduceTransparencyAttribute();

  useAppCommands();

  useEffect(() => {
    let active = true;
    let stopAgentBridge = () => {};
    let stopStatusWatch = () => {};
    let stopReminders = () => {};
    let stopLibrary = () => {};
    const stopThemeWatch = watchSystemTheme();
    const stopRememberingNote = rememberOpenNote();
    const stopUpdateChecks = startUpdateChecks();
    // The scheduled backup used to run during bootstrap and nowhere else, so a
    // machine left open for a fortnight backed up exactly once. The command is
    // already gated on when the last one ran, so an extra tick is free.
    const backupHeartbeat = window.setInterval(
      () => void runScheduledBackupCommand(),
      BACKUP_HEARTBEAT_MS,
    );
    const accessPoll = window.setInterval(
      () => void refreshLibraryAccess(),
      LIBRARY_ACCESS_POLL_MS,
    );
    const stopIndex = useAttachmentStore.subscribe(() => {
      if (!useLibraryAccessStore.getState().status?.readOnly) void indexPdfsCommand();
    });
    const maintenanceIdle = window.setTimeout(() => {
      if (!useLibraryAccessStore.getState().status?.readOnly) {
        void indexPdfsCommand();
        void collectAssetGarbageCommand();
      }
    }, LAUNCH_MAINTENANCE_IDLE_MS);
    void (async () => {
      await Promise.all([loadSettings(), refreshLibraryAccess()]);
      setLocale(useSettingsStore.getState().settings.locale);
      if (!active) return;
      stopLibrary = await watchLibraryChanges().catch(() => () => {});
      if (!active) {
        stopLibrary();
        return;
      }
      // The note the student left comes first: its read is asked for before
      // the sidebar's, and neither waits for the other (plan §2.1 step 2).
      await Promise.all([restoreLastOpenNote(), bootstrap()]);
      const readOnly = useLibraryAccessStore.getState().status?.readOnly === true;
      if (!readOnly) {
        const pending = await firstRunPendingCommand();
        if (pending.ok && pending.value) useUiStore.getState().setWelcome('firstRun');
      }
      if (!active) return;
      performance.mark('notabene-ready');
      performance.measure('notabene-startup', 'notabene-start', 'notabene-ready');
      document.documentElement.dataset.ready = 'true';
      void appWindow.processStartedAt().then(measureNativeLaunch, () => {});
      stopAgentBridge = await startAgentBridge();
      stopStatusWatch = await watchMcpStatus();
      if (!active) {
        stopAgentBridge();
        stopStatusWatch();
        return;
      }
      // After bootstrap, so the first sweep — the one that delivers whatever
      // came due while the app was closed — runs against a loaded library.
      stopReminders = startReminderScheduler();
      if (!readOnly)
        void checkCalendarFeedsCommand()
          .then(({ changed, failed }) => {
            if (active && (changed || failed))
              useUiStore
                .getState()
                .showStatusNotice(i18n.t(changed ? 'feeds.available' : 'feeds.error'));
          })
          .catch(() => useUiStore.getState().showStatusNotice(i18n.t('feeds.error')));
      await useMcpStore.getState().initialize();
      if (!readOnly) await purgeExpiredTrashCommand();
      await runScheduledBackupCommand();
    })();
    return () => {
      stopIndex();
      stopLibrary();
      delete document.documentElement.dataset.ready;
      active = false;
      window.clearInterval(backupHeartbeat);
      window.clearInterval(accessPoll);
      window.clearTimeout(maintenanceIdle);
      stopAgentBridge();
      stopStatusWatch();
      stopReminders();
      stopThemeWatch();
      stopRememberingNote();
      stopUpdateChecks();
    };
  }, [loadSettings, refreshLibraryAccess, bootstrap]);

  useEffect(() => {
    setLocale(locale);
  }, [locale]);

  useEffect(() => {
    document.documentElement.dataset.focus = String(focusMode);
    return () => {
      delete document.documentElement.dataset.focus;
    };
  }, [focusMode]);

  useEffect(() => {
    document.documentElement.dataset.chrome = chromeRevealed ? 'revealed' : 'hidden';
    return () => {
      delete document.documentElement.dataset.chrome;
    };
  }, [chromeRevealed]);

  // The shell fills the window edge to edge; the OS draws the frame. As on
  // macOS Tahoe, the sidebar runs the window's full height and floats as an
  // inset glass panel over the window material, with the traffic lights at
  // its head; the toolbar, columns and status bar sit beside it in an opaque
  // content column (`globals.css`, *Window material*).
  return (
    <div className="nb-shell flex h-full w-full overflow-hidden">
      <CollapsiblePane open={sidebarVisible} width={SIDEBAR_WIDTH}>
        <div className="nb-sidebar-dock h-full">
          <div className="nb-sidebar-panel flex h-full flex-col">
            {/* The traffic lights sit here; the strip is the drag region a
                full-height sidebar takes over from the title bar. */}
            <div data-tauri-drag-region="true" className="nb-sidebar-head shrink-0" />
            <Sidebar />
          </div>
        </div>
      </CollapsiblePane>
      <div className="nb-content relative flex min-w-0 flex-1 flex-col">
        <TitleBar />
        {/* The panes are not locked shut in concentration mode — toggling one
          peeks it and toggles it away again, which is what keeps the rest of
          the app reachable without leaving the mode. `setFocusMode` closes
          them on entry and puts them back on exit. */}
        <div className="flex min-h-0 flex-1">
          <CollapsiblePane open={showList} width={NOTE_LIST_WIDTH}>
            {showingTrashedTasks ? (
              <TrashedTaskList />
            ) : showingTasks ? (
              <TaskList />
            ) : (
              <NoteList />
            )}
          </CollapsiblePane>
          {/* The typewriter look is scoped to this column, not to `html`: warm
            stock and softened ink belong to the page being written, and must
            not follow a peeked inspector or an open dialog around. */}
          <main
            className={
              taskPane
                ? 'nb-under-titlebar relative flex min-w-0 flex-1 flex-col bg-[var(--nb-surface)]'
                : 'nb-under-titlebar nb-editor-surface relative flex min-w-0 flex-1 flex-col bg-[var(--nb-paper)]'
            }
          >
            {taskPane ? (
              // No `ReadingControls`: nothing here is being read, and the warm
              // paper surface belongs to prose rather than to a form.
              <TaskDetail />
            ) : (
              <>
                <ReadingControls />
                <EditorPane />
              </>
            )}
            <StatusBar />
          </main>
          <CollapsiblePane
            open={rightOpen}
            edge="end"
            width={slides ? slidesWidth : INSPECTOR_WIDTH}
          >
            {/* Floats as an inset panel, mirroring the sidebar; opaque, because
                what it holds is read closely. */}
            <div className="nb-inspector-dock h-full">
              <div className="nb-inspector-panel h-full">
                {slides ? (
                  <Suspense fallback={null}>
                    <SlidePane slides={slides} />
                  </Suspense>
                ) : (
                  <Inspector />
                )}
              </div>
            </div>
          </CollapsiblePane>
        </div>
      </div>
      <CommandPalette />
      <SettingsWindow />
      {/* Asked before anything else can be typed over: this is the one moment
          the choice is still the user's to make. */}
      <RecoveryPrompt />
      <TemplatePicker />
      <ExportDialog />
      <MergeNotesDialog />
      <ImportDocumentDialog />
      <ImportSourceDialog />
      <WelcomeScreen />
      <HelpDialog />
      <CalendarExportDialog />
      <CalendarImportDialog />
      <CheckDialog />
      <SynthesisDialog />
      <VisualizeDialog />
      <FlashcardsDialog />
      <PodcastDialog />
      <TaskDialog />
      <TaskCalendarDialog />
      <TaskBreakdownDialog />
      <CourseVocabularyDialog />
      <EditorConflictDialog />
      <Suspense fallback={null}>
        {pdfReading && <PdfReader request={pdfReading} />}
      </Suspense>
      <Suspense fallback={null}>{graphOpen && <GraphView />}</Suspense>
    </div>
  );
}
