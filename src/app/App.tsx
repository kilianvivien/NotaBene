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
import { typingRests } from '@/lib/utils/typing';
import { measureLaunch } from '@/lib/perf';
import { appWindow } from '@/lib/adapters';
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

// Opened now and then, so their code waits until the first time
// (plan §2.1 step 2). What a student meets in the first second stays above.
const SettingsWindow = onDemand(
  () => import('./settings/SettingsWindow').then((m) => m.SettingsWindow),
  (ui) => ui.settingsOpen,
);
const TemplatePicker = onDemand(
  () => import('./organization/TemplatePicker').then((m) => m.TemplatePicker),
  (ui) => ui.templatePickerOpen,
);
const ExportDialog = onDemand(
  () => import('./export/ExportDialog').then((m) => m.ExportDialog),
  (ui) => ui.exportOpen,
);
const MergeNotesDialog = onDemand(
  () => import('./shell/MergeNotesDialog').then((m) => m.MergeNotesDialog),
  (ui) => ui.mergeOpen,
);
const ImportDocumentDialog = onDemand(
  () => import('./import/ImportDocumentDialog').then((m) => m.ImportDocumentDialog),
  (ui) => ui.documentImportSource !== null,
);
const ImportSourceDialog = onDemand(
  () => import('./import/ImportSourceDialog').then((m) => m.ImportSourceDialog),
  (ui) => ui.sourceImportOpen,
);
const WelcomeScreen = onDemand(
  () => import('./onboarding/WelcomeScreen').then((m) => m.WelcomeScreen),
  (ui) => ui.welcome !== null,
);
const HelpDialog = onDemand(
  () => import('./help/HelpDialog').then((m) => m.HelpDialog),
  (ui) => ui.helpOpen,
);
const CalendarExportDialog = onDemand(
  () => import('./tasks/CalendarDialogs').then((m) => m.CalendarExportDialog),
  (ui) => ui.calendarExportOpen,
);
const CalendarImportDialog = onDemand(
  () => import('./tasks/CalendarDialogs').then((m) => m.CalendarImportDialog),
  (ui) => ui.calendarImportOpen,
);
const CheckDialog = onDemand(
  () => import('./ai/CheckDialog').then((m) => m.CheckDialog),
  (ui) => ui.aiRewriteOpen,
);
const SynthesisDialog = onDemand(
  () => import('./ai/SynthesisDialog').then((m) => m.SynthesisDialog),
  (ui) => ui.aiSynthesisOpen,
);
const VisualizeDialog = onDemand(
  () => import('./ai/VisualizeDialog').then((m) => m.VisualizeDialog),
  (ui) => ui.aiVisualizeOpen,
);
const FlashcardsDialog = onDemand(
  () => import('./ai/FlashcardsDialog').then((m) => m.FlashcardsDialog),
  (ui) => ui.aiFlashcardsOpen,
);
const PodcastDialog = onDemand(
  () => import('./ai/PodcastDialog').then((m) => m.PodcastDialog),
  (ui) => ui.aiPodcastOpen,
);
const TaskCalendarDialog = onDemand(
  () => import('./tasks/TaskCalendarDialog').then((m) => m.TaskCalendarDialog),
  (ui) => ui.taskCalendarOpen,
);
const TaskBreakdownDialog = onDemand(
  () => import('./tasks/TaskBreakdownDialog').then((m) => m.TaskBreakdownDialog),
  (ui) => ui.taskBreakdownFor !== null,
);
const CourseVocabularyDialog = onDemand(
  () =>
    import('./vocabulary/CourseVocabularyDialog').then((m) => m.CourseVocabularyDialog),
  (ui) => ui.vocabularyRequest !== null,
);
const SlidePane = lazy(() =>
  import('./slides/SlidePane').then((m) => ({ default: m.SlidePane })),
);
const PdfReader = lazy(() =>
  import('@/editor/attachments/PdfReader').then((m) => ({ default: m.PdfReader })),
);
const GraphView = lazy(() =>
  import('./graph/GraphView').then((m) => ({ default: m.GraphView })),
);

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
      () => void typingRests().then(runScheduledBackupCommand),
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
        void typingRests().then(collectAssetGarbageCommand);
      }
    }, LAUNCH_MAINTENANCE_IDLE_MS);
    void (async () => {
      // Together, because none of them needs another. Listening comes before
      // the first read, so a change made in between is not missed.
      [stopLibrary] = await Promise.all([
        watchLibraryChanges().catch(() => () => {}),
        loadSettings(),
        refreshLibraryAccess(),
      ]);
      if (!active) {
        stopLibrary();
        return;
      }
      setLocale(useSettingsStore.getState().settings.locale);
      // The note the student left comes before the lists around it: it is
      // what they came back for, and native reads are answered in order.
      await restoreLastOpenNote();
      if (!active) return;
      await bootstrap();
      const readOnly = useLibraryAccessStore.getState().status?.readOnly === true;
      if (!readOnly) {
        const pending = await firstRunPendingCommand();
        if (pending.ok && pending.value) useUiStore.getState().setWelcome('firstRun');
      }
      if (!active) return;
      document.documentElement.dataset.ready = 'true';
      void measureLaunch(appWindow.launchedAt);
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
      await typingRests();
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
                  <Suspense>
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
      <Suspense>{pdfReading && <PdfReader request={pdfReading} />}</Suspense>
      <Suspense>{graphOpen && <GraphView />}</Suspense>
    </div>
  );
}
