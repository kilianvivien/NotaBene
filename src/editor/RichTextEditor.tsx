import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { Editor } from '@tiptap/core';
import { useTranslation } from 'react-i18next';
import { registerSelectedText } from '@/lib/notes/selectedText';
import type { DocNode, NoteDoc } from '@/lib/schema';
import {
  releaseImageDrawingJobsCommand,
  retryImageDrawingCommand,
  startImageDrawingCommand,
  storeImageCommand,
} from '@/lib/commands';
import {
  createNoteCommand,
  resolveWikiTitleCommand,
  setCourseTermCommand,
} from '@/lib/commands';
import { library } from '@/lib/adapters';
import { buildPdfSourceHref, parsePdfSourceHref } from '@/lib/pdf/sourceLinks';
import { TaskPicker } from '@/app/tasks/TaskPicker';
import { WikipediaDialog } from './wikipedia/WikipediaDialog';
import { DefineDialog } from './define/DefineDialog';
import { definitionInsertPosition, selectedTerm } from './define/selectedTerm';
import { definitionCallout } from '@/lib/notes/definitionCallout';
import {
  noteOpenStartedAt,
  registerCoEditor,
  useEditorStore,
  watchNotePaint,
} from '@/lib/state/editorStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { useUiStore } from '@/lib/state/uiStore';
import { editorExtensions } from './extensions';
import { EXTERNAL_WRITE, patchTopLevelBlocks } from './externalDoc';
import {
  concentrationPluginKey,
  type ConcentrationState,
} from './extensions/Concentration';
import {
  currentCompletion,
  dismissWordCompletion,
  type WordCompletionOptions,
} from './extensions/WordCompletion';
import { paragraphText, rangeFor } from './proofread/paragraphText';
import {
  formatOffset,
  parseAudioAnchor,
  refreshLectureAnchors,
  type LectureAnchorsOptions,
} from './extensions/LectureAnchors';
import { activeRecording } from '@/lib/state/recordingStore';
import { createDictationWriter } from './dictationWriter';
import {
  registerDictationWriterFactory,
  registerImageDrawingHost,
} from './commandBridge';
import {
  adoptImageDrawing,
  imageDrawingJobAt,
  placeImageDrawing,
  stepPastImage,
  trackImageDrawing,
} from './extensions/ImageDrawingJobs';
import { useImageDrawingStore } from '@/lib/state/imageDrawingStore';
import { useSlidesStore, visibleSlide } from '@/lib/state/slidesStore';
import { useLecturePlaybackStore } from '@/lib/state/lecturePlaybackStore';
import { inlineText } from '@/lib/review/lecture';
import { closeHistory } from '@/editor/historyBoundary';
import {
  OPEN_REFRESH_MS,
  completionIndexFor,
  configureVocabulary,
  ensureCompletionIndex,
} from '@/lib/vocabulary/cache';
import {
  acceptedCompletions,
  learnedCount,
  learnedScope,
  recordAcceptedCompletion,
} from '@/lib/vocabulary/learned';
import {
  allowCompletion,
  isCompletionRefused,
  refuseCompletion,
} from '@/lib/refusals/refusals';
import { transcriptEditedCommand } from '@/lib/commands/transcriptEditCommands';
import type { TranscriptEditsOptions } from './extensions/TranscriptEdits';

/** Accepted completions after which the `auto` Tab hint retires. */
const HINT_LESSONS = 5;
import {
  registerBlockRevealer,
  registerEditorCommandRunner,
  registerParagraphChecker,
  type AcceptedCorrection,
  type ParagraphTarget,
  registerPdfExcerptInserter,
  type EditorCommand,
} from './commandBridge';
import { registerEditorPrompt, type EditorPromptRequest } from './editorPrompt';
import { EditorPromptDialog } from './EditorPromptDialog';
import { TableControls } from './TableControls';
import { EditorContextMenu } from './EditorContextMenu';
import {
  SelectionAssistDialog,
  type SelectionAssistRequest,
} from './SelectionAssistDialog';
import { selectionTarget } from './selectionTarget';
import { Toolbar } from './Toolbar';
import { SlashMenu, type SlashState } from './SlashMenu';
import { WikiLinkMenu, type WikiLinkState } from './WikiLinkMenu';
import { FindReplaceBar } from './FindReplaceBar';
import { markdownToDoc } from './markdown';
import { longDateLabel } from '@/lib/utils/calendar';
import { newId } from '@/lib/schema';
import { afterPaint, measureSince } from '@/lib/perf';
import { countAssetImages, watchNoteImages } from './imageTiming';
import './editor.css';

interface RichTextEditorProps {
  sharedHistory?: boolean;
  doc: NoteDoc;
  editable?: boolean;
  onChange(doc: NoteDoc): void;
}

function looksLikeMarkdown(text: string): boolean {
  return /(^|\n)(#{1,6}\s|[-*+]\s|>\s|```|\$\$\s*$|\d+[.)]\s|\|.+\|)/m.test(text);
}

export function RichTextEditor({
  doc,
  editable = true,
  onChange,
  sharedHistory = false,
}: RichTextEditorProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  // ProseMirror nodes are immutable. Reuse unchanged blocks, including
  // their original JSON when the editor adds default attributes on load.
  const blocks = useRef(new WeakMap<ProseMirrorNode, DocNode>());
  const lastEmitted = useRef<{ json: NoteDoc; node: ProseMirrorNode } | null>(null);
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [wikiLink, setWikiLink] = useState<WikiLinkState | null>(null);
  const taskPickerOpen = useUiStore((state) => state.taskPickerOpen);
  const closeTaskPicker = useUiStore((state) => state.closeTaskPicker);
  const wikipediaOpen = useUiStore((state) => state.wikipediaOpen);
  const closeWikipedia = useUiStore((state) => state.closeWikipedia);
  const defineRequest = useUiStore((state) => state.defineRequest);
  const closeDefine = useUiStore((state) => state.closeDefine);
  const [assistRequest, setAssistRequest] = useState<SelectionAssistRequest | null>(null);
  const closeAssist = useCallback(() => setAssistRequest(null), []);
  const [findOpen, setFindOpen] = useState(false);
  const [prompt, setPrompt] = useState<EditorPromptRequest | null>(null);
  const resolvePromptRef = useRef<((value: string | null) => void) | null>(null);
  const [, refresh] = useState(0);
  // Read through the store rather than subscribing: editing either in Settings
  // must not remount the editor the user is typing in.
  const resolveAbbreviations = useCallback(
    () => useSettingsStore.getState().settings.abbreviations,
    [],
  );
  const resolveConcentration = useCallback((): ConcentrationState => {
    const { focus } = useSettingsStore.getState().settings;
    return {
      active: useUiStore.getState().focusMode,
      lineFocus: focus.lineFocus,
      blockCaret: focus.appearance === 'typewriter',
      typewriterScrolling: focus.typewriterScrolling,
    };
  }, []);
  // The course is read from the store at each keystroke rather than captured:
  // this editor instance outlives the note it was created for.
  const completion = useMemo((): WordCompletionOptions => {
    const scope = () => learnedScope(useEditorStore.getState().note?.courseId ?? null);
    return {
      resolve: () => {
        const note = useEditorStore.getState().note;
        return note ? completionIndexFor(note.courseId) : null;
      },
      settings: () => useSettingsStore.getState().settings.completion,
      triggers: resolveAbbreviations,
      learned: (key) => learnedCount(scope(), key),
      onAccept: (key) => {
        const learn = useSettingsStore.getState().settings.completion.learn;
        recordAcceptedCompletion(scope(), learn && key ? key : null);
        if (key) allowCompletion(scope(), key);
      },
      refused: (key) => isCompletionRefused(scope(), key),
      onRefuse: (key) => {
        const learn = useSettingsStore.getState().settings.completion.learn;
        if (learn && key) refuseCompletion(scope(), key);
      },
      hintWanted: () => acceptedCompletions() < HINT_LESSONS,
    };
  }, [resolveAbbreviations]);
  // Read at each keystroke for the same reason as the course above. Anchors
  // only get markers for recordings the player found on *this* note.
  const lectureAnchors = useMemo(
    (): Partial<LectureAnchorsOptions> => ({
      active: activeRecording,
      noteId: () => useEditorStore.getState().note?.id ?? null,
      available: () => {
        const playback = useLecturePlaybackStore.getState();
        return playback.noteId === useEditorStore.getState().note?.id
          ? new Set(playback.recordings.map((recording) => recording.id))
          : new Set<string>();
      },
      play: (anchor) => void useLecturePlaybackStore.getState().playAnchor(anchor),
      label: (offsetMs) => t('recording.playFrom', { time: formatOffset(offsetMs) }),
      slide: () => {
        const slide = visibleSlide();
        // Before the file has opened, the page is only where it was left.
        return slide?.pages
          ? { attachmentId: slide.attachmentId, page: slide.page }
          : null;
      },
      decks: () => {
        const { noteId, decks } = useSlidesStore.getState();
        return noteId === useEditorStore.getState().note?.id
          ? new Set(decks.map((deck) => deck.id))
          : new Set<string>();
      },
      showSlide: (anchor) => {
        const deck = useSlidesStore
          .getState()
          .decks.find((entry) => entry.id === anchor.attachmentId);
        if (deck) useUiStore.getState().openSlides(deck, anchor.page);
      },
      slideLabel: (page) => t('slides.show', { page }),
    }),
    [t],
  );
  // The note pane only: elsewhere there is no open note to speak of.
  const transcriptEdits = useMemo(
    (): TranscriptEditsOptions =>
      sharedHistory
        ? {
            onEdited: ({ doc, before, after }) => {
              const note = useEditorStore.getState().note;
              if (!note) return;
              void transcriptEditedCommand({
                noteId: note.id,
                courseId: note.courseId,
                doc: doc.toJSON() as NoteDoc,
                before,
                after,
              });
            },
          }
        : {},
    [sharedHistory],
  );
  const extensions = useMemo(
    () =>
      editorExtensions(
        t('editor.bodyPlaceholder'),
        resolveAbbreviations,
        resolveConcentration,
        completion,
        lectureAnchors,
        sharedHistory,
        transcriptEdits,
      ),
    [
      resolveAbbreviations,
      resolveConcentration,
      completion,
      lectureAnchors,
      sharedHistory,
      transcriptEdits,
      t,
    ],
  );
  const noteId = useEditorStore((state) => state.note?.id);
  const noteCourseId = useEditorStore((state) => state.note?.courseId);
  const completionEnabled = useSettingsStore(
    (state) => state.settings.completion.enabled,
  );
  const completionPresence = useSettingsStore(
    (state) => state.settings.completion.presence,
  );
  useEffect(() => configureVocabulary(completionPresence), [completionPresence]);

  // Start building the course's vocabulary as soon as a note of it opens, so
  // it is usually ready before the first word is finished. Idle-scheduled
  // inside the cache; nothing here waits on it.
  useEffect(() => {
    if (!editable || !completionEnabled || noteCourseId === undefined) return;
    void ensureCompletionIndex(noteCourseId, OPEN_REFRESH_MS).catch(() => undefined);
  }, [editable, completionEnabled, completionPresence, noteId, noteCourseId]);

  const insertImages = useCallback(async (files: File[]) => {
    const editor = editorRef.current;
    if (!editor) return;
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      const stored = await storeImageCommand(file);
      if (!stored.ok) continue;
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'image',
          attrs: {
            assetId: stored.value.id,
            alt: file.name,
            caption: '',
            align: 'center',
            width: 640,
          },
        })
        .run();
    }
  }, []);

  /**
   * The resolver is a ref and both callbacks are stable on purpose. This
   * component re-renders on every ProseMirror transaction, and `ModalOverlay`
   * re-runs its focus trap whenever `onClose` changes identity — a fresh
   * closure here made focus-restore and transaction chase each other until
   * React gave up on the update depth.
   */
  const ask = useCallback(
    (request: EditorPromptRequest) =>
      new Promise<string | null>((resolve) => {
        // One prompt at a time: whatever was already open is dismissed rather
        // than left with a promise nobody will ever settle.
        resolvePromptRef.current?.(null);
        resolvePromptRef.current = resolve;
        setPrompt(request);
      }),
    [],
  );

  const resolvePrompt = useCallback((value: string | null) => {
    const resolve = resolvePromptRef.current;
    resolvePromptRef.current = null;
    setPrompt(null);
    resolve?.(value);
  }, []);

  useEffect(() => registerEditorPrompt(ask), [ask]);

  const editor = useEditor({
    extensions,
    content: doc,
    editable,
    editorProps: {
      attributes: {
        class: 'nb-prosemirror',
        'aria-label': t('editor.bodyPlaceholder'),
      },
      handlePaste(_view, event) {
        const clipboard = event.clipboardData;
        if (!clipboard) return false;
        const imageFiles = [...clipboard.files].filter((file) =>
          file.type.startsWith('image/'),
        );
        if (imageFiles.length) {
          event.preventDefault();
          void insertImages(imageFiles);
          return true;
        }
        if (clipboard.getData('text/html')) return false;
        const text = clipboard.getData('text/plain');
        if (!looksLikeMarkdown(text)) return false;
        event.preventDefault();
        editorRef.current?.commands.insertContent(markdownToDoc(text).content);
        return true;
      },
      handleDrop(_view, event) {
        const dataTransfer = event.dataTransfer;
        if (!dataTransfer) return false;
        const imageFiles = [...dataTransfer.files].filter((file) =>
          file.type.startsWith('image/'),
        );
        if (!imageFiles.length) return false;
        event.preventDefault();
        void insertImages(imageFiles);
        return true;
      },
      handleClick(view, position, event) {
        const sourceLink =
          event.target instanceof Element
            ? event.target.closest<HTMLAnchorElement>('a[href^="notabene-pdf:"]')
            : null;
        if (sourceLink) {
          const source = parsePdfSourceHref(sourceLink.getAttribute('href') ?? '');
          if (!source) return false;
          event.preventDefault();
          void library
            .listAttachments(useUiStore.getState().selectedNoteId ?? '')
            .then((attachments) => {
              const attachment = attachments.find(
                (candidate) => candidate.id === source.attachmentId,
              );
              if (attachment) {
                useUiStore
                  .getState()
                  .openPdfReader(attachment, source.page, source.annotationId);
              }
            })
            .catch(() => undefined);
          return true;
        }
        const element =
          event.target instanceof Element
            ? event.target.closest<HTMLAnchorElement>('a[data-wiki-link]')
            : null;
        if (!element) return false;
        event.preventDefault();
        const noteId = element.getAttribute('data-note-id');
        const title = element.getAttribute('data-title') ?? element.textContent ?? '';
        void (async () => {
          let targetId = noteId;
          if (!targetId) {
            // A note of that title may already exist — an imported vault's
            // links all arrive this way. Only a title nobody has creates one.
            targetId = await resolveWikiTitleCommand(title);
            if (!targetId) {
              if (!view.editable) return;
              const created = await createNoteCommand({ title });
              if (!created.ok) return;
              targetId = created.value.id;
            }
            const node = view.state.doc.nodeAt(position);
            if (view.editable && node?.type.name === 'wikiLink') {
              view.dispatch(
                view.state.tr.setNodeMarkup(position, undefined, {
                  ...node.attrs,
                  noteId: targetId,
                }),
              );
            }
          }
          useUiStore.getState().selectNote(targetId);
          await useEditorStore.getState().openNote(targetId);
        })();
        return true;
      },
    },
    onUpdate({ editor: current, transaction }) {
      // Someone else's write, already in the store: not the student's edit.
      if (transaction.getMeta(EXTERNAL_WRITE)) return;
      // From the keystroke, on the transaction's clock, to the frame after.
      const typedAt = performance.now() - (Date.now() - transaction.time);
      afterPaint(() =>
        measureSince('notabene-keystroke-paint', typedAt, {
          size: current.state.doc.content.size,
        }),
      );
      const root = current.state.doc;
      const content: DocNode[] = [];
      root.forEach((child) => {
        let block = blocks.current.get(child);
        if (!block) {
          block = child.toJSON() as DocNode;
          blocks.current.set(child, block);
        }
        content.push(block);
      });
      const attrs = { ...root.attrs, ...docRef.current.attrs };
      const json: NoteDoc = { type: 'doc', content };
      if (Object.keys(attrs).length) json.attrs = attrs;
      lastEmitted.current = { json, node: current.state.doc };
      onChange(json);
    },
    onTransaction({ transaction }) {
      if (sharedHistory && transaction.getMeta('nbHistoryBoundary'))
        useEditorStore.getState().breakHistory();
      refresh((value) => value + 1);
    },
  });

  // Keyed by note id. Capture the start once so image tracking can stay
  // off the first paint's critical path even if the paint completes first.
  const [openedAt] = useState(noteOpenStartedAt);
  useLayoutEffect(() => {
    if (editor && noteId && editable) return watchNotePaint(noteId);
  }, [editor, noteId, editable]);

  useEffect(() => {
    if (!editor || !noteId || openedAt === null) return;
    return watchNoteImages(
      editor.view.dom,
      countAssetImages(docRef.current),
      openedAt,
      noteId,
    );
  }, [editor, noteId, openedAt]);

  // The open note's editor tells the store when an IME is composing, so an
  // agent's write waits instead of cutting the composition short.
  useEffect(() => {
    if (!editor || !sharedHistory) return;
    return registerCoEditor({
      composing: () => !editor.isDestroyed && editor.view.composing,
    });
  }, [editor, sharedHistory]);

  useEffect(() => {
    // TipTap emits an `update` from `setEditable` by default even though the
    // document did not change. That made opening every note mark it dirty and
    // bump `updatedAt`, so date-sorted lists treated a view as an edit.
    editor?.setEditable(editable, false);
  }, [editor, editable]);
  editorRef.current = editor;

  useEffect(() => {
    if (!editor) return;
    // The store gives the editor back the exact object it just emitted.
    // Re-serializing both trees on this path made every edit proportional to
    // the entire note, and could reset the editor when attrs live outside it.
    if (
      lastEmitted.current?.json === doc &&
      lastEmitted.current.node === editor.state.doc
    ) {
      return;
    }
    const current = JSON.stringify(editor.getJSON());
    const incoming = JSON.stringify(doc);
    if (current !== incoming) {
      // The open note's editor takes an outside change block by block, so
      // the student's caret stays put while an agent writes beside it.
      const outcome = sharedHistory
        ? patchTopLevelBlocks(editor, doc, blocks.current)
        : 'unsupported';
      if (outcome === 'applied') {
        lastEmitted.current = { json: doc, node: editor.state.doc };
        return;
      }
      editor.commands.setContent(doc, { emitUpdate: false });
    }
    const root = editor.state.doc;
    if (root.childCount === doc.content.length) {
      root.forEach((child, _offset, index) => {
        const original = doc.content[index]!;
        if (child.type.name === original.type) blocks.current.set(child, original);
      });
    }
  }, [doc, editor, sharedHistory]);

  /**
   * Concentration decorations are derived from the selection, so they only get
   * recomputed when a transaction lands. Toggling line focus in Settings while
   * the editor sits idle is a change with no transaction behind it — this is
   * the nudge. History-free, because redecorating is not an edit.
   */
  useEffect(() => {
    if (!editor) return;
    const nudge = () => {
      if (editor.isDestroyed) return;
      editor.view.dispatch(
        editor.view.state.tr
          .setMeta(concentrationPluginKey, 'refresh')
          .setMeta('addToHistory', false),
      );
    };
    const stopSettings = useSettingsStore.subscribe((state, previous) =>
      state.settings.focus === previous.settings.focus ? undefined : nudge(),
    );
    const stopUi = useUiStore.subscribe((state, previous) =>
      state.focusMode === previous.focusMode ? undefined : nudge(),
    );
    return () => {
      stopSettings();
      stopUi();
    };
  }, [editor]);

  // Wait for this note's document to reach TipTap before scrolling. Opening
  // a result should preserve the caret and never start playback.
  const passage = useUiStore((state) => state.passage);
  useEffect(() => {
    if (!editor || !passage || passage.noteId !== noteId || !editable) return;
    const frame = requestAnimationFrame(() => {
      const ui = useUiStore.getState();
      if (editor.isDestroyed || ui.passage !== passage || ui.selectedNoteId !== noteId)
        return;
      useUiStore.setState({ passage: null });
      const element = editor.view.dom.children.item(passage.index);
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // An animation and not a class: the editor watches its DOM for changes.
      element?.animate?.(
        [
          { backgroundColor: 'var(--nb-accent-soft)' },
          { backgroundColor: 'transparent' },
        ],
        { duration: 2200, easing: 'ease-in' },
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, editable, noteId, passage, doc]);

  // How the Review tab shows a proposal's place in the note.
  useEffect(() => {
    if (!editor) return;
    return registerBlockRevealer((target) => {
      if (editor.isDestroyed) return false;
      const { view } = editor;
      const found: number[] = [];
      view.state.doc.descendants((node, position) => {
        if (!node.isTextblock) return true;
        const anchor = parseAudioAnchor(node.attrs.audioAnchor);
        const matches = target.anchor
          ? anchor?.recordingId === target.anchor.recordingId &&
            anchor.offsetMs === target.anchor.offsetMs
          : inlineText(node.toJSON() as DocNode)
              .replace(/\s+/g, ' ')
              .trim() === target.text;
        if (matches) found.push(position);
        return false;
      });
      const position = target.last ? found[found.length - 1] : found[0];
      const element = position === undefined ? null : view.nodeDOM(position);
      if (!(element instanceof HTMLElement)) return false;
      element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return true;
    });
  }, [editor]);

  // A recording kept, removed or found: redraw the markers. No transaction
  // would otherwise ask the plugin to look again.
  useEffect(() => {
    if (!editor) return;
    return useLecturePlaybackStore.subscribe((state, previous) => {
      if (
        !editor.isDestroyed &&
        (state.recordings !== previous.recordings || state.noteId !== previous.noteId)
      ) {
        refreshLectureAnchors(editor.view);
      }
    });
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    return useSlidesStore.subscribe((state, previous) => {
      if (!editor.isDestroyed && state.decks !== previous.decks) {
        refreshLectureAnchors(editor.view);
      }
    });
  }, [editor]);

  const run = useCallback(
    async (command: EditorCommand): Promise<boolean> => {
      const current = editorRef.current;
      if (!current) return false;

      switch (command) {
        case 'correctSelection':
        case 'rewriteSelection': {
          const target = selectionTarget(current);
          if (!current.isEditable || !target) {
            useUiStore.getState().showStatusNotice(t('contextMenu.selectionLimit'));
            return false;
          }
          setAssistRequest({
            target,
            mode: command === 'correctSelection' ? 'correct' : 'rewrite',
            noteId: useEditorStore.getState().note?.id,
          });
          return true;
        }
        case 'bold':
          return current.chain().focus().toggleBold().run();
        case 'italic':
          return current.chain().focus().toggleItalic().run();
        case 'underline':
          return current.chain().focus().toggleUnderline().run();
        case 'highlight':
          return current
            .chain()
            .focus()
            .toggleHighlight({ color: 'var(--nb-mark)' })
            .run();
        case 'code':
          return current.chain().focus().toggleCode().run();
        case 'imageDrawing': {
          const { selection } = current.state;
          const note = useEditorStore.getState().note;
          if (
            !current.isEditable ||
            !note ||
            !(selection instanceof NodeSelection) ||
            selection.node.type.name !== 'image'
          )
            return false;
          const pos = selection.from;
          // One job per image: asking again is a retry if it failed, and
          // otherwise not a second request.
          const existing = imageDrawingJobAt(current.state, pos);
          if (existing) retryImageDrawingCommand(existing);
          else {
            const path = Array.from({ length: selection.$from.depth + 1 }, (_, depth) =>
              selection.$from.index(depth),
            );
            const jobId = startImageDrawingCommand({
              noteId: note.id,
              path,
              image: selection.node.toJSON(),
            });
            trackImageDrawing(current.view, jobId, pos);
          }
          stepPastImage(current, pos);
          return true;
        }
        case 'image':
          inputRef.current?.click();
          return true;
        case 'drawing':
          return current
            .chain()
            .focus()
            .insertContent({ type: 'drawing', attrs: { title: t('editor.drawing') } })
            .run();
        case 'table':
          return current
            .chain()
            .focus()
            .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
            .run();
        case 'callout':
          return current
            .chain()
            .focus()
            .insertContent({
              type: 'callout',
              attrs: { kind: 'info' },
              content: [{ type: 'paragraph' }],
            })
            .run();
        case 'math': {
          const latex = await ask({
            title: t('editor.mathPrompt'),
            value: '',
            math: true,
          });
          if (latex === null || !latex.trim()) return false;
          return current
            .chain()
            .focus()
            .insertContent({ type: 'mathBlock', attrs: { latex } })
            .run();
        }
        case 'footnote':
        case 'endnote': {
          const note = await ask({
            title:
              command === 'endnote'
                ? t('longForm.endnotePrompt')
                : t('longForm.footnotePrompt'),
            value: '',
          });
          if (note === null || !note.trim()) return false;
          return current
            .chain()
            .focus()
            .insertContent({
              type: 'footnote',
              attrs: {
                id: newId(),
                kind: command === 'endnote' ? 'endnote' : 'footnote',
                note: note.trim(),
              },
            })
            .run();
        }
        case 'link': {
          const previous = current.getAttributes('link').href as string | undefined;
          const href = await ask({
            title: t('editor.linkPrompt'),
            value: previous ?? 'https://',
            placeholder: 'https://',
          });
          if (href === null) return false;
          if (!href)
            return current.chain().focus().extendMarkRange('link').unsetLink().run();
          return current.chain().focus().extendMarkRange('link').setLink({ href }).run();
        }
        /**
         * Today's date as plain text at the caret.
         *
         * Text, not a node: a date stamped at the head of a lecture note has to
         * survive every export and stay editable afterwards — the student may
         * append "(partiel)" to it — and a custom node would need a schema bump
         * plus five export paths to earn nothing. It is capitalized only at the
         * start of a block, because French lowercases the weekday and "lundi"
         * mid-sentence is correct while "lundi" opening a line is not.
         */
        case 'date': {
          const { locale } = useSettingsStore.getState().settings;
          const atBlockStart = current.state.selection.$from.parentOffset === 0;
          return (
            current
              .chain()
              .focus()
              // A text node rather than a bare string: `insertContent` parses a
              // string as HTML, and note content should never take that route.
              .insertContent({
                type: 'text',
                text: longDateLabel(new Date(), locale, atBlockStart),
              })
              .run()
          );
        }
        // Opened through `uiStore` rather than mounted by whatever ran the
        // command: the menu bar has no editor to hand, and a dialog owned by
        // the slash menu would unmount the moment focus left it.
        case 'wikipedia':
          useUiStore.getState().openWikipedia();
          return true;
        /**
         * Define the word under the caret.
         *
         * The selection is read here, at the moment the command runs, and
         * travels to the dialog as a value. Nothing about it can be recovered
         * once the dialog has focus and the student has clicked somewhere to
         * think.
         */
        case 'define': {
          useUiStore.getState().openDefine(selectedTerm(current));
          return true;
        }
        /**
         * Put a word on the course's list, or take it off for good.
         *
         * "Never suggest" prefers the word on screen as a suggestion over the
         * word under the caret: the moment a student reaches for it is the
         * moment a wrong suggestion has just appeared.
         */
        case 'vocabularyAdd':
        case 'vocabularyIgnore': {
          const notice = useUiStore.getState().showStatusNotice;
          const suggestion = currentCompletion(current.state);
          const word =
            command === 'vocabularyIgnore' && suggestion
              ? suggestion.term
              : selectedTerm(current).term;
          if (!word.trim()) {
            notice(t('vocabulary.noWord'));
            return false;
          }
          const courseId = useEditorStore.getState().note?.courseId;
          if (!courseId) {
            notice(t('vocabulary.noCourse'));
            return false;
          }
          const status = command === 'vocabularyAdd' ? 'accepted' : 'rejected';
          const result = await setCourseTermCommand({ courseId, term: word, status });
          if (!result.ok) {
            notice(
              result.code === 'invalid_input'
                ? t('vocabulary.notATerm')
                : t('vocabulary.saveFailed'),
            );
            return false;
          }
          if (status === 'rejected') dismissWordCompletion(current.view);
          notice(
            t(status === 'accepted' ? 'vocabulary.added' : 'vocabulary.ignored', {
              term: result.value.term,
            }),
          );
          return true;
        }
        case 'find':
          setFindOpen(true);
          return true;
      }
    },
    [ask, t],
  );

  // The check dialog lives with the other AI dialogs; this is how it finds
  // the paragraph at the caret and hands corrections back.
  useEffect(
    () =>
      registerParagraphChecker({
        current: () => (editorRef.current ? paragraphTarget(editorRef.current) : null),
        apply: (target, corrections) =>
          editorRef.current
            ? applyCorrections(editorRef.current, target, corrections)
            : false,
      }),
    [],
  );

  useEffect(() => registerEditorCommandRunner(run), [run]);

  useEffect(
    () =>
      registerSelectedText(() => {
        const state = editorRef.current?.state;
        if (!state || state.selection.empty) return null;
        const { from, to } = state.selection;
        return state.doc.textBetween(from, to, '\n\n', '\n').trim() || null;
      }),
    [],
  );
  // Image → drawing jobs outlive the editor: pick up this note's (the student
  // left and came back mid-request), and be the place a finished one lands.
  useEffect(() => {
    if (!editor || !noteId) return;
    for (const job of Object.values(useImageDrawingStore.getState().jobs)) {
      if (job.target.noteId === noteId && job.status !== 'done')
        adoptImageDrawing(editor, job.id, job.target);
    }
    const unregister = registerImageDrawingHost(noteId, {
      place: (jobId, drawing) => placeImageDrawing(editor, jobId, drawing),
    });
    return () => {
      unregister();
      releaseImageDrawingJobsCommand(noteId);
    };
  }, [editor, noteId]);

  useEffect(() => {
    if (!editor || !noteId) return;
    return registerDictationWriterFactory((targetId) =>
      targetId === noteId ? createDictationWriter(editor, targetId) : null,
    );
  }, [editor, noteId]);

  useEffect(() => {
    if (!editor) return;
    return registerPdfExcerptInserter((input) => {
      const source = t('pdf.sourceAttribution', {
        name: input.sourceName,
        page: input.page,
      });
      const content = [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: input.text }],
        },
        ...(input.comment
          ? [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    marks: [{ type: 'italic' }],
                    text: input.comment,
                  },
                ],
              },
            ]
          : []),
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              marks: [
                {
                  type: 'link',
                  attrs: {
                    href: buildPdfSourceHref({
                      attachmentId: input.attachmentId,
                      annotationId: input.annotationId,
                      page: input.page,
                    }),
                  },
                },
              ],
              text: source,
            },
          ],
        },
      ];
      return editor.chain().focus().insertContent({ type: 'blockquote', content }).run();
    });
  }, [editor, t]);

  useEffect(() => {
    if (!editor) return;
    const update = () => {
      const { $from } = editor.state.selection;
      if (!$from.parent.isTextblock) {
        setSlash(null);
        setWikiLink(null);
        return;
      }
      const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
      const match = before.match(/(?:^|\s)\/([^\s/]*)$/);
      const wikiMatch = before.match(/(?:^|\s)\[\[([^\]\n]*)$/);
      if (wikiMatch) {
        const query = wikiMatch[1] ?? '';
        const from = editor.state.selection.from - query.length - 2;
        const coords = editor.view.coordsAtPos(editor.state.selection.from);
        setWikiLink({
          query,
          from,
          to: editor.state.selection.from,
          x: coords.left,
          y: coords.bottom + 6,
        });
        setSlash(null);
        return;
      }
      setWikiLink(null);
      if (!match) {
        setSlash(null);
        return;
      }
      const query = match[1] ?? '';
      const from = editor.state.selection.from - query.length - 1;
      const coords = editor.view.coordsAtPos(editor.state.selection.from);
      setSlash({
        query,
        from,
        to: editor.state.selection.from,
        x: coords.left,
        y: coords.bottom + 6,
      });
    };
    editor.on('transaction', update);
    return () => {
      editor.off('transaction', update);
    };
  }, [editor]);

  if (!editor) return null;

  return (
    <div className="nb-rich-editor">
      {/* One sticky row, not two stacked strips. The find bar used to be its
          own sticky element above the toolbar, which put a floating panel
          between the note title and the formatting controls and pushed the
          body down whenever it opened. */}
      {editable && (
        <div className="nb-editor-bar">
          <Toolbar editor={editor} run={(command) => void run(command)} />
          <FindReplaceBar
            editor={editor}
            open={findOpen}
            onClose={() => setFindOpen(false)}
          />
        </div>
      )}
      <EditorContent editor={editor} />
      <EditorContextMenu key={noteId} editor={editor} />
      {assistRequest && (
        <SelectionAssistDialog
          editor={editor}
          request={assistRequest}
          onClose={closeAssist}
        />
      )}
      {editable && <TableControls editor={editor} />}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(event) => {
          void insertImages([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
      {slash && (
        <SlashMenu
          editor={editor}
          state={slash}
          close={() => setSlash(null)}
          run={(command) => void run(command)}
        />
      )}
      {wikiLink && (
        <WikiLinkMenu
          editor={editor}
          state={wikiLink}
          currentNoteId={useEditorStore.getState().note?.id ?? null}
          close={() => setWikiLink(null)}
        />
      )}
      {/* Mounted here rather than inside the slash menu, which unmounts the
          moment focus leaves it — taking the dialog with it. */}
      <TaskPicker
        open={taskPickerOpen}
        onClose={closeTaskPicker}
        onChoose={(task) =>
          editor
            .chain()
            .focus()
            .insertContent({
              type: 'taskRef',
              attrs: { taskId: task.id, label: task.title },
            })
            .run()
        }
      />
      <WikipediaDialog
        open={wikipediaOpen}
        noteId={useEditorStore.getState().note?.id ?? null}
        onClose={closeWikipedia}
        onInsertLink={(hit) =>
          editor
            .chain()
            .focus()
            // The title as the link text, so the prose reads as a citation
            // rather than as a URL someone dropped in mid-sentence.
            .insertContent({
              type: 'text',
              text: hit.title,
              marks: [{ type: 'link', attrs: { href: hit.url } }],
            })
            .run()
        }
      />
      <DefineDialog
        request={defineRequest}
        noteTitle={useEditorStore.getState().note?.title ?? ''}
        onClose={closeDefine}
        onInsert={(definition) =>
          editor
            .chain()
            .focus()
            .insertContentAt(
              definitionInsertPosition(editor.state.selection),
              definitionCallout(definition),
            )
            .run()
        }
      />
      <EditorPromptDialog request={prompt} onResolve={resolvePrompt} />
    </div>
  );
}

/**
 * The paragraph the caret is in: the textblock, not the top-level block — a
 * list is many paragraphs, and "this paragraph" is the line being looked at.
 */
function paragraphTarget(editor: Editor): ParagraphTarget | null {
  const { $from } = editor.state.selection;
  const block = $from.parent;
  const text =
    block.isTextblock && !block.type.spec.code ? paragraphText(block).text : '';
  if (!text.trim()) return null;
  return { paragraph: text, from: $from.start(), to: $from.end() };
}

/**
 * Apply the corrections the student ticked, as one undoable edit.
 *
 * Refused if the paragraph changed while the model was reading it: the
 * offsets were computed for the text that was sent, and applying them to
 * different text would rewrite the wrong words.
 */
function applyCorrections(
  editor: Editor,
  target: ParagraphTarget,
  corrections: AcceptedCorrection[],
): boolean {
  const { doc } = editor.state;
  if (target.from < 0 || target.to > doc.content.size) return false;
  const $start = doc.resolve(target.from);
  const block = $start.parent;
  if ($start.start() !== target.from || !block.isTextblock) return false;
  const mapped = paragraphText(block);
  if (mapped.text !== target.paragraph) return false;

  const tr = closeHistory(editor.state.tr);
  // From the end backwards, so an earlier replacement cannot shift the
  // positions of a later one.
  for (const correction of [...corrections].sort((a, b) => b.index - a.index)) {
    const range = rangeFor(
      mapped,
      target.from,
      correction.index,
      correction.original.length,
    );
    if (!range) continue;
    if (correction.replacement)
      tr.insertText(correction.replacement, range.from, range.to);
    else tr.delete(range.from, range.to);
  }
  if (!tr.docChanged) return false;
  editor.view.dispatch(tr);
  editor.commands.focus();
  return true;
}
