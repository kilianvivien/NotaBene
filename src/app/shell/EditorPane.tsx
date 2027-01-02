import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { undoNoteCommand, redoNoteCommand } from '@/lib/commands/historyCommands';
import { useEditorStore } from '@/lib/state/editorStore';
import { RichTextEditor } from '@/editor/RichTextEditor';
import { useLibraryAccessStore } from '@/lib/state/libraryAccessStore';
import { DocumentMap } from '@/app/longForm/DocumentMap';
import { useUiStore } from '@/lib/state/uiStore';
import { useAttachmentStore } from '@/lib/state/attachmentStore';
import { useSlidesStore } from '@/lib/state/slidesStore';
import { AgentEditNotice } from './AgentEditNotice';
import { TermOfferNotice } from './TermOfferNotice';
import { LecturePlayer } from '@/app/recording/LecturePlayer';

export function EditorPane() {
  const { t } = useTranslation();
  const note = useEditorStore((state) => state.note);
  const change = useEditorStore((state) => state.lastAgentChange);
  const setTitle = useEditorStore((state) => state.setTitle);
  const applyDoc = useEditorStore((state) => state.applyDoc);
  const readOnly = useLibraryAccessStore((state) => state.status?.readOnly === true);
  const documentMapVisible = useUiStore((state) => state.documentMapVisible);
  const titleRef = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const title = titleRef.current;
    if (!title) return;
    title.style.height = 'auto';
    const lineHeight = Number.parseFloat(getComputedStyle(title).lineHeight);
    const maximumHeight = lineHeight * 3;
    title.style.height = `${Math.min(title.scrollHeight, maximumHeight)}px`;
    title.style.overflowY = title.scrollHeight > maximumHeight ? 'auto' : 'hidden';
  }, [note?.title]);

  // Which PDFs could be shown beside this note: the markers and ⌥⌘Y both ask.
  const noteId = note?.id;
  const pageRef = useRef<HTMLDivElement>(null);
  const [historyError, setHistoryError] = useState<'error' | 'agent' | null>(null);
  useEffect(() => {
    const page = pageRef.current;
    setHistoryError(null);
    if (!page || !noteId || readOnly) return;
    const move = (event: Event, redo: boolean) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (
        target !== titleRef.current &&
        (!target.closest('.nb-prosemirror') ||
          target.closest('input,textarea,[contenteditable="false"]'))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const command = redo ? redoNoteCommand : undoNoteCommand;
      void command(noteId).then((result) => {
        if (useEditorStore.getState().note?.id !== noteId) return;
        if (result.ok) setHistoryError(null);
        else
          setHistoryError(
            (result.details as { agentChange?: boolean } | undefined)?.agentChange
              ? 'agent'
              : 'error',
          );
      });
    };
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === 'z') move(event, event.shiftKey);
      else if (event.ctrlKey && event.key.toLowerCase() === 'y') move(event, true);
    };
    // Native Edit menu and accessibility actions arrive as beforeinput.
    const input = (event: InputEvent) => {
      if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo')
        move(event, event.inputType === 'historyRedo');
    };
    page.addEventListener('keydown', key, true);
    page.addEventListener('beforeinput', input, true);
    return () => {
      page.removeEventListener('keydown', key, true);
      page.removeEventListener('beforeinput', input, true);
    };
  }, [noteId, readOnly]);
  const revision = useAttachmentStore((state) => state.revision);
  useEffect(() => {
    if (noteId)
      void useSlidesStore
        .getState()
        .load(noteId)
        .catch(() => undefined);
  }, [noteId, revision]);

  if (!note) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center">
        <p className="text-[14px] text-nb-text-2">{t('editor.noSelection')}</p>
        <p className="text-[12px] text-nb-text-3">{t('editor.noSelectionHint')}</p>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <div className="nb-editor-scroll flex flex-1 overflow-y-auto">
        <div className="nb-long-form-layout mx-auto flex w-full items-start justify-center">
          {documentMapVisible && (
            <DocumentMap doc={note.doc} editable={!readOnly} onChange={applyDoc} />
          )}
          <div
            ref={pageRef}
            className="nb-editor-page min-w-0 flex-1 px-10 pb-28 pt-9"
            style={{ maxWidth: 'calc(var(--nb-editor-measure) + 5rem)' }}
          >
            {historyError && (
              <p role="alert" className="text-sm text-[var(--nb-danger)]">
                {t(
                  historyError === 'agent'
                    ? 'editor.historyAgent'
                    : 'editor.historyError',
                )}
              </p>
            )}
            <textarea
              ref={titleRef}
              data-editor-title=""
              rows={1}
              value={note.title}
              readOnly={readOnly}
              onChange={(event) => setTitle(event.target.value.replaceAll(/\r?\n/g, ' '))}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                document.querySelector<HTMLElement>('.nb-prosemirror')?.focus();
              }}
              placeholder={t('editor.titlePlaceholder')}
              aria-label={t('editor.titlePlaceholder')}
              autoComplete="off"
              className="mb-3 block w-full resize-none bg-transparent font-semibold tracking-[-0.03em] placeholder:text-nb-text-3 focus:outline-none"
              style={{
                fontSize: 'var(--nb-editor-title-size)',
                lineHeight: 1.08,
              }}
            />
            <RichTextEditor
              sharedHistory
              key={note.id}
              doc={note.doc}
              editable={!readOnly}
              onChange={applyDoc}
            />
            <LecturePlayer noteId={note.id} readOnly={readOnly} />
          </div>
        </div>
      </div>
      {!readOnly && !(change && change.after.id === note.id) && (
        <TermOfferNotice key={`offer-${note.id}`} noteId={note.id} />
      )}
      {change && change.after.id === note.id && (
        <AgentEditNotice
          key={change.after.updatedAt}
          change={change}
          page={pageRef}
          readOnly={readOnly}
        />
      )}
    </div>
  );
}
