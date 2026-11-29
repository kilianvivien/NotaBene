/**
 * The application command table.
 *
 * Every menu item, every keyboard shortcut, and every chrome button that is not
 * note content resolves to one id in `APP_COMMAND_IDS` and one entry here. The
 * native macOS menu is *built from this table* (`src/lib/adapters/menu/`), so
 * the menu cannot drift from the commands and the labels arrive already
 * translated instead of needing a second FR/EN table in Rust.
 *
 * Commands whose feature has not shipped are listed with the phase they land
 * in, and appear disabled rather than absent: a Format menu that is missing
 * until Phase B reads as a broken app, while one that is greyed out reads as an
 * app under construction. `runAppCommand` refuses them with `not_supported`
 * rather than doing nothing quietly.
 *
 * *Calqo's `APP_COMMAND_IDS` is the pattern; the phase column is ours.*
 */
import { useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { useSpeechStore } from '@/lib/state/speechStore';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { isTranscriptNote } from '@/lib/review/lecture';
import { useLibraryAccessStore } from '@/lib/state/libraryAccessStore';
import { useDictationStore } from '@/lib/state/dictationStore';
import { SKIP_MS, useLecturePlaybackStore } from '@/lib/state/lecturePlaybackStore';
import { toggleSlides, visibleSlide } from '@/lib/state/slidesStore';
import { useUiStore } from '@/lib/state/uiStore';
import { useUpdaterStore } from '@/lib/state/updaterStore';
import { docStats } from '@/lib/notes/docText';
import { appWindow, asr, externalLinks } from '@/lib/adapters';
import { createNoteCommand } from './noteCommands';
import { createCourseCommand } from './organizationCommands';
import { exportTimetableCommand } from './calendarCommands';
import { startLectureCommand } from './lectureCommands';
import i18n from '@/lib/i18n';
import { beginDocumentImportCommand } from './importCommands';
import { fail, ok, USER, type CommandContext, type CommandResult } from './types';
import { runEditorCommand, type EditorCommand } from '@/editor/commandBridge';

export const APP_COMMAND_IDS = [
  'app.commandPalette',
  'app.settings',
  'app.checkUpdates',
  'note.new',
  'note.quick',
  'note.newFromTemplate',
  'course.new',
  'note.importDocument',
  'note.importFromApp',
  'note.save',
  'note.merge',
  'note.export',
  'backup.create',
  'backup.restore',
  'edit.find',
  'edit.wordCompletion',
  'vocabulary.addWord',
  'vocabulary.ignoreWord',
  'vocabulary.open',
  'format.bold',
  'format.italic',
  'format.underline',
  'format.highlight',
  'format.code',
  'insert.image',
  'insert.drawing',
  'insert.table',
  'insert.callout',
  'insert.math',
  'insert.link',
  'insert.footnote',
  'insert.endnote',
  'insert.date',
  'insert.wikipedia',
  'note.readAloud',
  'recording.toggle',
  'recording.dictation',
  'recording.playPause',
  'recording.skipBack',
  'recording.skipForward',
  'recording.transcribe',
  'view.toggleSidebar',
  'view.toggleInspector',
  'view.documentMap',
  'view.focusMode',
  'ai.rewrite',
  'ai.correctSelection',
  'ai.rewriteSelection',
  'ai.synthesize',
  'ai.ask',
  'ai.visualize',
  'ai.imageDrawing',
  'ai.define',
  'ai.vocabularyReview',
  'ai.flashcards',
  'ai.podcast',
  'ai.agent',
  'task.new',
  'tasks.exportCalendar',
  'timetable.export',
  'lecture.start',
  'lecture.review',
  'slides.toggle',
  'slides.previous',
  'slides.next',
  'tasks.importCalendar',
  'view.tasks',
  'view.taskCalendar',
  'view.graph',
  'help.welcome',
  'help.documentation',
  'help.github',
] as const;

export type AppCommandId = (typeof APP_COMMAND_IDS)[number];

/** The phase a command becomes real. `A` means it works today. */
export type CommandPhase =
  'A' | 'B' | 'C' | 'D' | 'E' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M' | 'N' | 'O' | 'P';

export interface AppCommand {
  id: AppCommandId;
  /** i18n key, resolved when the menu is built and again on a locale change. */
  labelKey: string;
  /** Tauri accelerator syntax. The web keybinding layer parses the same string,
   * so a shortcut is written once whichever shell is running. */
  accelerator?: string;
  landsIn: CommandPhase;
  run?(context: CommandContext): Promise<CommandResult<unknown>> | CommandResult<unknown>;
}

/** Export a timetable and say how it went, in the student's language. Shared
 * by the menu command and the course's context menu. */
export async function exportTimetable(
  courseId?: string,
): Promise<CommandResult<unknown>> {
  const result = await exportTimetableCommand(courseId);
  const notice = useUiStore.getState().showStatusNotice;
  if (result.ok) {
    notice(i18n.t('timetable.exported', { count: result.value.exported }));
  } else if (result.code !== 'cancelled') {
    const reason = (result.details as { reason?: string } | undefined)?.reason;
    notice(
      translate(
        reason === 'nothing_to_export'
          ? 'timetable.nothingToExport'
          : 'timetable.exportFailed',
      ),
    );
  }
  return result;
}

async function openNewNote(): Promise<CommandResult<unknown>> {
  const view = useUiStore.getState().view;
  const location =
    view.kind === 'course'
      ? { courseId: view.courseId, sectionId: view.sectionId ?? null }
      : {};
  const result = await createNoteCommand(location);
  if (!result.ok) return result;
  // Select *and* open: a new note that does not land you in the editor is a
  // new note you have to go and find.
  useUiStore.getState().selectNote(result.value.id);
  await useEditorStore.getState().openNote(result.value.id);
  return result;
}

async function openQuickNote(): Promise<CommandResult<unknown>> {
  const result = await createNoteCommand({
    title: translate('noteList.quickNoteTitle'),
    courseId: null,
    sectionId: null,
  });
  if (!result.ok) return result;
  useUiStore.getState().setView({ kind: 'inbox' });
  useUiStore.getState().selectNote(result.value.id);
  await useEditorStore.getState().openNote(result.value.id);
  return result;
}

/** Playback acts on the open note's audio; with none there is nothing to do,
 * and saying so beats a shortcut that silently does nothing. */
async function lectureAction(
  action: (
    playback: ReturnType<typeof useLecturePlaybackStore.getState>,
  ) => Promise<void>,
): Promise<CommandResult<unknown>> {
  const playback = useLecturePlaybackStore.getState();
  const noteId = useEditorStore.getState().note?.id;
  if (!noteId || playback.noteId !== noteId || !playback.recordings.length) {
    return fail('not_found', translate('recording.noAudio'));
  }
  await action(playback);
  return ok(undefined);
}

/** AI actions all need something to work on. Refusing with a named reason beats
 * opening a dialog that can only say "no note selected". */
function requireNote(open: () => void) {
  return (): CommandResult<unknown> => {
    if (!useEditorStore.getState().note) {
      return fail('not_found', 'open a note first');
    }
    open();
    return ok(undefined);
  };
}

/**
 * The course whose vocabulary a command means: the open note's, or else the
 * course the list is showing. A note with no course has no list of its own —
 * it completes from the library — so there is nothing to open for it.
 */
function vocabularyCourse(): string | null {
  const note = useEditorStore.getState().note;
  if (note) return note.courseId;
  const view = useUiStore.getState().view;
  return view.kind === 'course' ? view.courseId : null;
}

function openVocabulary(review: boolean) {
  return (): CommandResult<unknown> => {
    const courseId = vocabularyCourse();
    if (!courseId) {
      useUiStore.getState().showStatusNotice(translate('vocabulary.noCourse'));
      return fail('not_found', 'open a note in a course first');
    }
    useUiStore.getState().openVocabulary(courseId, review);
    return ok(undefined);
  };
}

function turnSlide(by: 1 | -1): CommandResult<unknown> {
  const slide = visibleSlide();
  if (!slide) return fail('not_found', translate('slides.none'));
  useUiStore.getState().turnSlide(slide.page + by);
  return ok(undefined);
}

function editorAction(command: EditorCommand) {
  return async (): Promise<CommandResult<unknown>> =>
    (await runEditorCommand(command))
      ? ok(undefined)
      : fail('not_supported', 'Open a note to use editor commands');
}

/**
 * True only while *we* put the window in fullscreen.
 *
 * Someone who was already fullscreen — `⌃⌘F`, the green button, a Space they
 * live in — must not be thrown back to a windowed desktop just because they
 * left concentration mode. So we only undo what we did.
 */
let enteredFullscreen = false;

/**
 * The single entry point for concentration mode: the command, the title bar
 * button and the Escape handler all come through here, so the session stamp and
 * the window state can never disagree with the flag.
 */
export async function setConcentrationMode(on: boolean): Promise<void> {
  const ui = useUiStore.getState();
  if (ui.focusMode === on) return;

  const note = useEditorStore.getState().note;
  ui.setFocusMode(on, note ? docStats(note.doc).words : 0);

  if (!useSettingsStore.getState().settings.focus.fullscreen) return;
  if (on) {
    if (await appWindow.isFullscreen()) return;
    enteredFullscreen = true;
    await appWindow.setFullscreen(true);
    return;
  }
  if (!enteredFullscreen) return;
  enteredFullscreen = false;
  await appWindow.setFullscreen(false);
}

export const APP_COMMANDS: Record<AppCommandId, AppCommand> = {
  /**
   * One field for "find a note" and "do a thing".
   *
   * ⌘K, because that is where a student's hands already go. It is the only
   * command that must never be unavailable — a palette that cannot open is a
   * palette nobody learns to trust — so it has no note or provider precondition.
   */
  'app.commandPalette': {
    id: 'app.commandPalette',
    labelKey: 'menu.commandPalette',
    accelerator: 'CmdOrCtrl+K',
    landsIn: 'A',
    run: () => {
      useUiStore.getState().setCommandPaletteOpen(true);
      return ok(undefined);
    },
  },
  'app.settings': {
    id: 'app.settings',
    labelKey: 'menu.settings',
    accelerator: 'CmdOrCtrl+,',
    landsIn: 'A',
    run: () => {
      useUiStore.getState().setSettingsOpen(true);
      return ok(undefined);
    },
  },
  /**
   * The answer to "is there a new version?" whatever it is. A background check
   * stays silent unless it finds something; this one also says "up to date"
   * or why it could not look, and offers a skipped version again.
   */
  'app.checkUpdates': {
    id: 'app.checkUpdates',
    labelKey: 'menu.checkUpdates',
    accelerator: 'CmdOrCtrl+Alt+U',
    landsIn: 'A',
    run: async () => {
      const outcome = await useUpdaterStore.getState().check({ manual: true });
      const notice = useUiStore.getState().showStatusNotice;
      if (outcome.kind === 'current') notice(translate('updates.upToDate'));
      if (outcome.kind === 'failed') {
        notice(translate(`updates.error.${outcome.reason}`));
        return fail('not_supported', `update check failed: ${outcome.reason}`);
      }
      return ok(outcome);
    },
  },
  'note.new': {
    id: 'note.new',
    labelKey: 'noteList.newNote',
    accelerator: 'CmdOrCtrl+N',
    landsIn: 'A',
    run: openNewNote,
  },
  'note.quick': {
    id: 'note.quick',
    labelKey: 'noteList.quickNote',
    accelerator: 'CmdOrCtrl+Shift+Q',
    landsIn: 'C',
    run: openQuickNote,
  },
  'note.newFromTemplate': {
    id: 'note.newFromTemplate',
    labelKey: 'organization.newFromTemplate',
    accelerator: 'CmdOrCtrl+Alt+N',
    landsIn: 'C',
    run: () => {
      useUiStore.getState().setTemplatePickerOpen(true);
      return ok(undefined);
    },
  },
  'course.new': {
    id: 'course.new',
    labelKey: 'sidebar.newCourse',
    accelerator: 'CmdOrCtrl+Shift+N',
    landsIn: 'A',
    run: (context) => createCourseCommand({ name: newCourseName() }, context),
  },
  'note.importDocument': {
    id: 'note.importDocument',
    labelKey: 'menu.convertDocumentToNote',
    accelerator: 'CmdOrCtrl+Shift+O',
    landsIn: 'H',
    run: beginDocumentImportCommand,
  },
  /**
   * One entry for every source. Obsidian, a Markdown folder and Notion are a
   * choice inside the dialog, not four menu items — the rest of the import is
   * the same whichever is picked.
   */
  'note.importFromApp': {
    id: 'note.importFromApp',
    labelKey: 'menu.importFromApp',
    // Beside Convert Document (⇧⌘O): both bring outside notes in.
    accelerator: 'CmdOrCtrl+Shift+Alt+O',
    landsIn: 'L',
    run: () => {
      useUiStore.getState().setSourceImportOpen(true);
      return ok(undefined);
    },
  },
  'note.save': {
    id: 'note.save',
    labelKey: 'menu.saveNow',
    accelerator: 'CmdOrCtrl+S',
    landsIn: 'A',
    // Autosave already owns saving; Cmd-S exists because a decade of muscle
    // memory says it must, and because flushing on demand before quitting or
    // exporting is genuinely useful.
    run: async () => {
      await useEditorStore.getState().flush();
      return ok(undefined);
    },
  },
  'note.merge': {
    id: 'note.merge',
    labelKey: 'menu.mergeNotes',
    accelerator: 'CmdOrCtrl+Alt+M',
    landsIn: 'I',
    run: () => {
      // Opens the dialog rather than merging. A keystroke that folds eleven
      // notes into one and trashes the originals is not one anybody should be
      // able to hit by accident, so the shortcut only ever raises the sheet.
      //
      // Unconditionally, as `note.export` does: a command that returns a
      // failure here has nowhere to show it — the menu path voids the result —
      // so the menu item would look broken. The dialog says what merging needs
      // and keeps its button disabled until it has it.
      useUiStore.getState().setMergeOpen(true);
      return ok(undefined);
    },
  },
  'note.export': {
    id: 'note.export',
    labelKey: 'menu.export',
    accelerator: 'CmdOrCtrl+Shift+E',
    landsIn: 'D',
    run: () => {
      useUiStore.getState().setExportOpen(true);
      return ok(undefined);
    },
  },
  'backup.create': {
    id: 'backup.create',
    labelKey: 'menu.backupNow',
    accelerator: 'CmdOrCtrl+Shift+B',
    landsIn: 'D',
    run: () => {
      useUiStore.getState().setSettingsTab('backups');
      useUiStore.getState().setSettingsOpen(true);
      return ok(undefined);
    },
  },
  'backup.restore': {
    id: 'backup.restore',
    labelKey: 'menu.restoreBackup',
    accelerator: 'CmdOrCtrl+Alt+B',
    landsIn: 'D',
    run: () => {
      useUiStore.getState().setSettingsTab('backups');
      useUiStore.getState().setSettingsOpen(true);
      return ok(undefined);
    },
  },

  'edit.find': {
    id: 'edit.find',
    labelKey: 'menu.find',
    accelerator: 'CmdOrCtrl+F',
    landsIn: 'C',
    run: editorAction('find'),
  },
  /**
   * Word completion on and off, for the lecture where it is getting in the
   * way. A setting rather than window state: someone who turns it off wants
   * it to stay off tomorrow.
   */
  'edit.wordCompletion': {
    id: 'edit.wordCompletion',
    labelKey: 'menu.wordCompletion',
    accelerator: 'CmdOrCtrl+Alt+K',
    landsIn: 'K',
    run: async () => {
      const { settings, update } = useSettingsStore.getState();
      const enabled = !settings.completion.enabled;
      await update({ completion: { ...settings.completion, enabled } });
      useUiStore
        .getState()
        .showStatusNotice(
          translate(enabled ? 'vocabulary.completionOn' : 'vocabulary.completionOff'),
        );
      return ok(undefined);
    },
  },
  'vocabulary.addWord': {
    id: 'vocabulary.addWord',
    labelKey: 'menu.addToVocabulary',
    accelerator: 'CmdOrCtrl+Alt+V',
    landsIn: 'K',
    run: editorAction('vocabularyAdd'),
  },
  'vocabulary.ignoreWord': {
    id: 'vocabulary.ignoreWord',
    labelKey: 'menu.neverSuggest',
    accelerator: 'CmdOrCtrl+Shift+Alt+V',
    landsIn: 'K',
    run: editorAction('vocabularyIgnore'),
  },
  'vocabulary.open': {
    id: 'vocabulary.open',
    labelKey: 'menu.courseVocabulary',
    accelerator: 'CmdOrCtrl+Shift+U',
    landsIn: 'K',
    run: openVocabulary(false),
  },

  'format.bold': {
    id: 'format.bold',
    labelKey: 'menu.bold',
    accelerator: 'CmdOrCtrl+B',
    landsIn: 'B',
    run: editorAction('bold'),
  },
  'format.italic': {
    id: 'format.italic',
    labelKey: 'menu.italic',
    accelerator: 'CmdOrCtrl+I',
    landsIn: 'B',
    run: editorAction('italic'),
  },
  'format.underline': {
    id: 'format.underline',
    labelKey: 'menu.underline',
    accelerator: 'CmdOrCtrl+U',
    landsIn: 'B',
    run: editorAction('underline'),
  },
  'format.highlight': {
    id: 'format.highlight',
    labelKey: 'menu.highlight',
    accelerator: 'CmdOrCtrl+Shift+H',
    landsIn: 'B',
    run: editorAction('highlight'),
  },
  'format.code': {
    id: 'format.code',
    labelKey: 'menu.code',
    accelerator: 'CmdOrCtrl+E',
    landsIn: 'B',
    run: editorAction('code'),
  },

  'insert.image': {
    id: 'insert.image',
    labelKey: 'menu.image',
    accelerator: 'CmdOrCtrl+Shift+I',
    landsIn: 'B',
    run: editorAction('image'),
  },
  'insert.drawing': {
    id: 'insert.drawing',
    labelKey: 'menu.drawing',
    accelerator: 'CmdOrCtrl+Shift+D',
    landsIn: 'B',
    run: editorAction('drawing'),
  },
  'insert.table': {
    id: 'insert.table',
    labelKey: 'menu.table',
    accelerator: 'CmdOrCtrl+Shift+T',
    landsIn: 'B',
    run: editorAction('table'),
  },
  'insert.callout': {
    id: 'insert.callout',
    labelKey: 'menu.callout',
    accelerator: 'CmdOrCtrl+Shift+C',
    landsIn: 'B',
    run: editorAction('callout'),
  },
  'insert.math': {
    id: 'insert.math',
    labelKey: 'menu.math',
    accelerator: 'CmdOrCtrl+Shift+M',
    landsIn: 'B',
    run: editorAction('math'),
  },
  'insert.link': {
    id: 'insert.link',
    labelKey: 'menu.link',
    // ⌘K is the command palette, as it is nearly everywhere else now.
    accelerator: 'CmdOrCtrl+Shift+K',
    landsIn: 'B',
    run: editorAction('link'),
  },
  /**
   * Long-form notes reach the menu bar like everything else.
   *
   * Footnotes and endnotes shipped in the toolbar's overflow menu and the slash
   * menu only, which put them behind two clicks and outside the one table the
   * native menu is generated from. A writer working through a chapter reaches
   * for the shortcut, not the "…" button.
   */
  'insert.footnote': {
    id: 'insert.footnote',
    labelKey: 'menu.footnote',
    accelerator: 'CmdOrCtrl+Alt+E',
    landsIn: 'B',
    run: editorAction('footnote'),
  },
  'insert.endnote': {
    id: 'insert.endnote',
    labelKey: 'menu.endnote',
    accelerator: 'CmdOrCtrl+Shift+Alt+E',
    landsIn: 'B',
    run: editorAction('endnote'),
  },

  /**
   * Today's date, at the caret.
   *
   * Insert rather than Format because it puts words on the page, and a keyboard
   * shortcut rather than only a slash-menu item because the gesture it replaces
   * — typing the date at the top of a fresh page — happens once per lecture,
   * before the note has any text for `/` to hang off.
   */
  'insert.date': {
    id: 'insert.date',
    labelKey: 'menu.date',
    accelerator: 'CmdOrCtrl+Alt+D',
    landsIn: 'B',
    run: editorAction('date'),
  },

  /**
   * Wikipedia, searched by title rather than pasted as a URL.
   *
   * Under Insert with the other things that put words on the page, even though
   * one of its two actions files an attachment instead: what the student is
   * doing is reaching for a source, and which half of it they keep is a choice
   * they make in the dialog.
   */
  'insert.wikipedia': {
    id: 'insert.wikipedia',
    labelKey: 'wikipedia.menu',
    accelerator: 'CmdOrCtrl+Alt+W',
    landsIn: 'B',
    run: editorAction('wikipedia'),
  },

  /**
   * Speak the open note.
   *
   * In the File-adjacent part of the table rather than under AI, because no
   * provider is involved: this is the note's own words through a macOS voice.
   * Pressing it while it is speaking stops it, which is what makes one shortcut
   * enough.
   */
  'note.readAloud': {
    id: 'note.readAloud',
    labelKey: 'menu.readAloud',
    accelerator: 'CmdOrCtrl+Shift+L',
    landsIn: 'G',
    run: async () => {
      const speech = useSpeechStore.getState();
      if (speech.status !== 'idle') {
        speech.stop();
        return ok(undefined);
      }
      const note = useEditorStore.getState().note;
      if (!note) return fail('not_found', 'open a note first');
      await speech.speak(note.plainText);
      return ok(undefined);
    },
  },

  /**
   * Lecture audio (plan §10.0, phase M). One shortcut starts and stops, like
   * reading aloud: a student reaching for it at the end of a lecture should
   * not have to remember a second one. Recording starts only from here — the
   * menu, the shortcut or the title-bar button — never on its own.
   */
  'recording.toggle': {
    id: 'recording.toggle',
    labelKey: 'menu.toggleRecording',
    accelerator: 'CmdOrCtrl+Alt+R',
    landsIn: 'M',
    run: async () => {
      if (useDictationStore.getState().status !== 'idle')
        return useDictationStore.getState().stop();
      const recording = useRecordingStore.getState();
      if (recording.status === 'recording') return recording.stop();
      if (recording.status !== 'idle') return fail('conflict', 'recording is busy');
      const note = useEditorStore.getState().note;
      if (!note) return fail('not_found', 'open a note first');
      return recording.start(note.id, note.title);
    },
  },
  'recording.dictation': {
    id: 'recording.dictation',
    labelKey: 'menu.dictation',
    accelerator: 'CmdOrCtrl+Alt+Shift+S',
    landsIn: 'N',
    run: () => {
      const dictation = useDictationStore.getState();
      if (dictation.status !== 'idle') return dictation.stop();
      const note = useEditorStore.getState().note;
      if (!note) return fail('not_found', translate('dictation.noteRequired'));
      return dictation.start(note.id);
    },
  },
  /** The trio sits on adjacent keys — ⌥⌘, ⌥⌘. ⌥⌘/ — so the hand that is
   * typing can scrub without looking. */
  'recording.playPause': {
    id: 'recording.playPause',
    labelKey: 'menu.lecturePlayPause',
    accelerator: 'CmdOrCtrl+Alt+Slash',
    landsIn: 'M',
    run: () => lectureAction((playback) => playback.toggle()),
  },
  'recording.skipBack': {
    id: 'recording.skipBack',
    labelKey: 'menu.lectureBack',
    accelerator: 'CmdOrCtrl+Alt+Comma',
    landsIn: 'M',
    run: () => lectureAction((playback) => playback.skip(-SKIP_MS)),
  },
  'recording.skipForward': {
    id: 'recording.skipForward',
    labelKey: 'menu.lectureForward',
    accelerator: 'CmdOrCtrl+Alt+Period',
    landsIn: 'M',
    run: () => lectureAction((playback) => playback.skip(SKIP_MS)),
  },
  /**
   * Transcription (plan §10.3, phase N). The recording the player has chosen,
   * or else the note's newest audio. It opens the player's small transcribe
   * popover; nothing is sent or decoded until Transcribe is pressed there.
   */
  'recording.transcribe': {
    id: 'recording.transcribe',
    labelKey: 'menu.transcribeRecording',
    // ⇧ on the record shortcut: the same lecture, turned into words.
    accelerator: 'CmdOrCtrl+Shift+Alt+R',
    landsIn: 'N',
    run: () => {
      if (!asr.supported())
        return fail('not_supported', translate('transcription.error.ASR_UNSUPPORTED'));
      const noteId = useEditorStore.getState().note?.id;
      const playback = useLecturePlaybackStore.getState();
      if (!noteId || playback.noteId !== noteId || !playback.recordings.length) {
        return fail('not_found', translate('recording.noAudio'));
      }
      const attachmentId = playback.currentId ?? playback.recordings[0]!.id;
      useUiStore.getState().setTranscribeTarget({ noteId, attachmentId });
      return ok(undefined);
    },
  },

  /** Both open a dialog: an export says how many tasks and which are left
   * out, an import shows what it would write, before either happens. */
  'tasks.exportCalendar': {
    id: 'tasks.exportCalendar',
    labelKey: 'menu.exportCalendar',
    accelerator: 'CmdOrCtrl+Shift+Alt+X',
    landsIn: 'L',
    run: () => {
      useUiStore.getState().setCalendarExportOpen(true);
      return ok(undefined);
    },
  },
  /** Today's note for the meeting under way, created the first time. */
  'lecture.start': {
    id: 'lecture.start',
    labelKey: 'menu.startLecture',
    accelerator: 'CmdOrCtrl+Shift+Alt+L',
    landsIn: 'P',
    run: async () => {
      const result = await startLectureCommand();
      if (!result.ok && result.code === 'not_found') {
        useUiStore.getState().showStatusNotice(result.message);
      }
      return result;
    },
  },
  /** The player's review popover, for the recording it has chosen. Nothing is
   * sent before its button is pressed. */
  'lecture.review': {
    id: 'lecture.review',
    labelKey: 'menu.reviewLecture',
    accelerator: 'CmdOrCtrl+Shift+Alt+A',
    landsIn: 'P',
    run: () => {
      const note = useEditorStore.getState().note;
      const noteId = note?.id;
      const playback = useLecturePlaybackStore.getState();
      if (!noteId || playback.noteId !== noteId || !playback.recordings.length) {
        return fail('not_found', translate('recording.noAudio'));
      }
      // Exactly when the player draws no Review button: naming a target there
      // would leave an overlay open with nothing on screen to close it.
      const readOnly = useLibraryAccessStore.getState().status?.readOnly === true;
      if (readOnly || !note || isTranscriptNote(note.doc)) {
        const message = translate('review.notHere');
        useUiStore.getState().showStatusNotice(message);
        return fail('not_supported', message);
      }
      const attachmentId = playback.currentId ?? playback.recordings[0]!.id;
      useUiStore.getState().setReviewTarget({ noteId, attachmentId });
      return ok(undefined);
    },
  },
  /** Slides beside the note (plan §4 item 6). ⌥⌘Y is Finder's own slideshow. */
  'slides.toggle': {
    id: 'slides.toggle',
    labelKey: 'menu.slides',
    accelerator: 'CmdOrCtrl+Alt+Y',
    landsIn: 'P',
    run: () => toggleSlides(translate('slides.none')),
  },
  'slides.previous': {
    id: 'slides.previous',
    labelKey: 'menu.previousSlide',
    accelerator: 'CmdOrCtrl+Alt+BracketLeft',
    landsIn: 'P',
    run: () => turnSlide(-1),
  },
  'slides.next': {
    id: 'slides.next',
    labelKey: 'menu.nextSlide',
    accelerator: 'CmdOrCtrl+Alt+BracketRight',
    landsIn: 'P',
    run: () => turnSlide(1),
  },
  /** The course on screen, or every course from anywhere else. */
  'timetable.export': {
    id: 'timetable.export',
    labelKey: 'menu.exportTimetable',
    accelerator: 'CmdOrCtrl+Shift+Alt+Y',
    landsIn: 'P',
    run: () => {
      const view = useUiStore.getState().view;
      return exportTimetable(view.kind === 'course' ? view.courseId : undefined);
    },
  },
  'tasks.importCalendar': {
    id: 'tasks.importCalendar',
    labelKey: 'menu.importCalendar',
    accelerator: 'CmdOrCtrl+Shift+Alt+I',
    landsIn: 'L',
    run: () => {
      useUiStore.getState().setCalendarImportOpen(true);
      return ok(undefined);
    },
  },
  'task.new': {
    id: 'task.new',
    labelKey: 'menu.newTask',
    // ⌘⇧T is taken; ⌘⌥T is free.
    accelerator: 'CmdOrCtrl+Alt+T',
    landsIn: 'J',
    run: () => {
      // Opens the dialog rather than creating a blank task: a to-do with no
      // title is a row nobody can act on.
      const ui = useUiStore.getState();
      const view = ui.view;
      ui.openTaskDialog({
        courseId:
          view.kind === 'tasks'
            ? view.courseId
            : view.kind === 'course'
              ? view.courseId
              : undefined,
      });
      return ok(undefined);
    },
  },
  'view.tasks': {
    id: 'view.tasks',
    labelKey: 'menu.tasks',
    // L for the task list. T belongs to `task.new`, which sits with the other
    // File-menu creates the way `course.new` does on Alt+N.
    accelerator: 'CmdOrCtrl+Alt+L',
    landsIn: 'J',
    run: () => {
      useUiStore.getState().openTasksView();
      return ok(undefined);
    },
  },

  'view.taskCalendar': {
    id: 'view.taskCalendar',
    labelKey: 'menu.taskCalendar',
    accelerator: 'CmdOrCtrl+Alt+C',
    landsIn: 'J',
    run: () => {
      useUiStore.getState().setTaskCalendarOpen(true);
      return ok(undefined);
    },
  },

  /** ⇧⌘G is Visualize and ⌥⌘G opens the repository, so the graph takes both
   * modifiers. It is opened far less often than the first. */
  'view.graph': {
    id: 'view.graph',
    labelKey: 'menu.graph',
    accelerator: 'CmdOrCtrl+Alt+Shift+G',
    landsIn: 'O',
    run: () => {
      useUiStore.getState().setGraphOpen(true);
      return ok(undefined);
    },
  },

  'view.toggleSidebar': {
    id: 'view.toggleSidebar',
    labelKey: 'menu.toggleSidebar',
    accelerator: 'CmdOrCtrl+Alt+S',
    landsIn: 'A',
    run: () => {
      useUiStore.getState().toggleSidebar();
      return ok(undefined);
    },
  },
  'view.toggleInspector': {
    id: 'view.toggleInspector',
    labelKey: 'menu.toggleInspector',
    accelerator: 'CmdOrCtrl+Alt+I',
    landsIn: 'A',
    run: () => {
      useUiStore.getState().toggleInspector();
      return ok(undefined);
    },
  },
  /** ⌥⌘D is the system's Dock toggle, so the document map takes O for outline. */
  'view.documentMap': {
    id: 'view.documentMap',
    labelKey: 'menu.documentMap',
    accelerator: 'CmdOrCtrl+Alt+O',
    landsIn: 'B',
    run: () => {
      useUiStore.getState().toggleDocumentMap();
      return ok(undefined);
    },
  },
  'view.focusMode': {
    id: 'view.focusMode',
    labelKey: 'menu.focusMode',
    accelerator: 'CmdOrCtrl+Shift+F',
    landsIn: 'A',
    run: async () => {
      await setConcentrationMode(!useUiStore.getState().focusMode);
      return ok(undefined);
    },
  },

  'ai.correctSelection': {
    id: 'ai.correctSelection',
    labelKey: 'contextMenu.correct',
    accelerator: 'CmdOrCtrl+Alt+Shift+K',
    landsIn: 'E',
    run: editorAction('correctSelection'),
  },
  'ai.rewriteSelection': {
    id: 'ai.rewriteSelection',
    labelKey: 'contextMenu.rewrite',
    accelerator: 'CmdOrCtrl+Alt+Shift+J',
    landsIn: 'E',
    run: editorAction('rewriteSelection'),
  },
  'ai.rewrite': {
    id: 'ai.rewrite',
    labelKey: 'ai.rewrite',
    accelerator: 'CmdOrCtrl+Shift+R',
    landsIn: 'E',
    run: requireNote(() => {
      useUiStore.getState().setAiRewriteOpen(true);
    }),
  },
  'ai.synthesize': {
    id: 'ai.synthesize',
    labelKey: 'menu.synthesize',
    accelerator: 'CmdOrCtrl+Shift+S',
    landsIn: 'E',
    run: requireNote(() => {
      useUiStore.getState().setAiSynthesisOpen(true);
    }),
  },
  'ai.ask': {
    id: 'ai.ask',
    labelKey: 'ai.ask',
    accelerator: 'CmdOrCtrl+Shift+A',
    landsIn: 'E',
    run: requireNote(() => {
      // The Ask panel is a tab, not a modal: the question is usually about the
      // paragraph you are looking at, and a dialog over the note would hide it.
      // Enter Ask explicitly because the shared tab remembers Agent mode.
      useAiStore.getState().setAgentMode(false);
      useUiStore.getState().setInspectorTab('ai');
    }),
  },
  /**
   * Define the selected word, into a callout.
   *
   * Under AI rather than Insert, unlike Wikipedia: what is inserted is not
   * something the student found and chose, it is something a model wrote, and
   * grouping it with the other model-written blocks is what keeps that visible
   * in the one place the whole feature set is listed.
   *
   * It runs through the editor because the selection is the argument — there is
   * no useful version of this command that the menu bar could run on its own.
   */
  'ai.imageDrawing': {
    id: 'ai.imageDrawing',
    labelKey: 'imageDrawing.menu',
    accelerator: 'CmdOrCtrl+Shift+Alt+P',
    landsIn: 'E',
    run: editorAction('imageDrawing'),
  },
  'ai.define': {
    id: 'ai.define',
    labelKey: 'define.menu',
    accelerator: 'CmdOrCtrl+Shift+Alt+D',
    landsIn: 'E',
    run: editorAction('define'),
  },
  'ai.vocabularyReview': {
    id: 'ai.vocabularyReview',
    labelKey: 'menu.vocabularyReview',
    accelerator: 'CmdOrCtrl+Shift+Alt+U',
    landsIn: 'K',
    run: openVocabulary(true),
  },
  /**
   * Mind map or diagram, chosen in the dialog. One entry for both: a map is
   * the note's concepts as a tree, a diagram is what causes, precedes or calls
   * what, and the dialog shows the two side by side so the difference is seen
   * rather than guessed from a menu label. It opens on the one chosen last.
   */
  'ai.visualize': {
    id: 'ai.visualize',
    labelKey: 'visualize.menu',
    accelerator: 'CmdOrCtrl+Shift+G',
    landsIn: 'G',
    run: requireNote(() => {
      useUiStore.getState().setAiVisualizeOpen(true);
    }),
  },
  'ai.flashcards': {
    id: 'ai.flashcards',
    labelKey: 'menu.flashcards',
    accelerator: 'CmdOrCtrl+Alt+F',
    landsIn: 'G',
    run: requireNote(() => {
      useUiStore.getState().setAiFlashcardsOpen(true);
    }),
  },
  'ai.podcast': {
    id: 'ai.podcast',
    labelKey: 'menu.podcast',
    accelerator: 'CmdOrCtrl+Alt+P',
    landsIn: 'G',
    run: requireNote(() => {
      useUiStore.getState().setAiPodcastOpen(true);
    }),
  },
  'ai.agent': {
    id: 'ai.agent',
    labelKey: 'agent.title',
    accelerator: 'CmdOrCtrl+Alt+A',
    landsIn: 'I',
    // The agent lives in the inspector's AI tab rather than in a modal, so the
    // shortcut reveals that tab and switches it over. It deliberately does not
    // require an open note: a library-wide run is the common case.
    run: () => {
      // `setInspectorTab` reveals the inspector as well, so this is the whole
      // journey from a keystroke to a composer.
      useUiStore.getState().setInspectorTab('ai');
      useAiStore.getState().setAgentMode(true);
      return ok(undefined);
    },
  },

  'help.welcome': {
    id: 'help.welcome',
    labelKey: 'menu.welcome',
    accelerator: 'CmdOrCtrl+Alt+Shift+W',
    landsIn: 'L',
    run: () => {
      useUiStore.getState().setWelcome('revisit');
      return ok(undefined);
    },
  },
  'help.documentation': {
    id: 'help.documentation',
    labelKey: 'menu.documentation',
    accelerator: 'CmdOrCtrl+Shift+Slash',
    landsIn: 'L',
    run: () => {
      useUiStore.getState().setHelpOpen(true);
      return ok(undefined);
    },
  },
  'help.github': {
    id: 'help.github',
    labelKey: 'menu.githubRepository',
    accelerator: 'CmdOrCtrl+Alt+G',
    landsIn: 'H',
    run: async () => {
      try {
        await externalLinks.open('https://github.com/kilianvivien/NotaBene');
        return ok(undefined);
      } catch (error) {
        return fail('not_supported', translate('error.openExternalLink'), error);
      }
    },
  },
};

/** Set by the shell so command labels can be translated where they are used.
 * Defaults to the key itself, which is at least legible in a test. */
let translate: (key: string) => string = (key) => key;

export function setCommandTranslator(translator: (key: string) => string): void {
  translate = translator;
}

export function commandLabel(id: AppCommandId): string {
  return translate(APP_COMMANDS[id].labelKey);
}

function newCourseName(): string {
  return translate('sidebar.newCourse');
}

export function isCommandAvailable(id: AppCommandId): boolean {
  return APP_COMMANDS[id].run !== undefined;
}

/**
 * Run a command by id. The MCP bridge does not come through here — agents call
 * the note commands directly — but the menu, the keyboard, and the chrome all
 * do, which is what keeps one shortcut from behaving differently from the menu
 * item beside it.
 */
export async function runAppCommand(
  id: AppCommandId,
  context: CommandContext = USER,
): Promise<CommandResult<unknown>> {
  const command = APP_COMMANDS[id];
  if (!command.run) {
    return fail('not_supported', `${id} lands in phase ${command.landsIn}`);
  }
  return command.run(context);
}

// ---------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------

interface Accelerator {
  key: string;
  /** The physical key for named punctuation. Shift changes what `/` produces
   * (it arrives as `?`), so ⇧⌘/ can only be recognised by where it is. */
  code?: string;
  meta: boolean;
  shift: boolean;
  alt: boolean;
}

/**
 * Tauri's names for keys that are not a letter, mapped to what a
 * `KeyboardEvent` actually reports. The native menu wants `Slash`; the webview
 * reports `/`, and without this the web keybinding layer silently never fires.
 */
const KEY_NAMES: Record<string, string> = {
  slash: '/',
  comma: ',',
  period: '.',
  minus: '-',
  plus: '+',
  equal: '=',
  bracketleft: '[',
  bracketright: ']',
  space: ' ',
};

const KEY_CODES: Record<string, string> = {
  slash: 'Slash',
  comma: 'Comma',
  period: 'Period',
  minus: 'Minus',
  equal: 'Equal',
  bracketleft: 'BracketLeft',
  bracketright: 'BracketRight',
};

/** Parse Tauri accelerator syntax. `CmdOrCtrl` maps to the platform's own
 * modifier, which on the only platform we ship is Command. */
function parseAccelerator(accelerator: string): Accelerator {
  const parts = accelerator.split('+');
  const raw = (parts[parts.length - 1] ?? '').toLowerCase();
  const key = KEY_NAMES[raw] ?? raw;
  const modifiers = parts.slice(0, -1).map((part) => part.toLowerCase());
  return {
    key: key.toLowerCase(),
    code: KEY_CODES[raw],
    meta: modifiers.includes('cmdorctrl') || modifiers.includes('cmd'),
    shift: modifiers.includes('shift'),
    alt: modifiers.includes('alt') || modifiers.includes('option'),
  };
}

function matches(event: KeyboardEvent, accelerator: Accelerator): boolean {
  // `event.key` is the *produced* character, so Alt-S on macOS arrives as "ß".
  // `event.code` is the physical key, which is what an accelerator names.
  const pressed =
    accelerator.key.length === 1 && /[a-z]/.test(accelerator.key)
      ? event.code === `Key${accelerator.key.toUpperCase()}`
      : event.key.toLowerCase() === accelerator.key ||
        (accelerator.code !== undefined && event.code === accelerator.code);

  const primary = event.metaKey || event.ctrlKey;
  return (
    pressed &&
    primary === accelerator.meta &&
    event.shiftKey === accelerator.shift &&
    event.altKey === accelerator.alt
  );
}

/**
 * Bind every command's accelerator to the window.
 *
 * Only for shells without a native menu bar — under macOS the menu owns these
 * key combinations, and binding them here too would run each command twice.
 * Returns an unsubscribe function.
 */
export function bindCommandKeys(): () => void {
  const bindings = APP_COMMAND_IDS.filter((id) => APP_COMMANDS[id].accelerator).map(
    (id) => ({
      id,
      accelerator: parseAccelerator(APP_COMMANDS[id].accelerator!),
    }),
  );

  const onKeyDown = (event: KeyboardEvent) => {
    for (const binding of bindings) {
      if (!matches(event, binding.accelerator)) continue;
      if (!isCommandAvailable(binding.id)) continue;
      event.preventDefault();
      void runAppCommand(binding.id);
      return;
    }
  };

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
