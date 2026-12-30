import {
  BookOpen,
  Download,
  Eye,
  File,
  Link2,
  FileOutput,
  FileText,
  Image,
  PanelRight,
  Paperclip,
  Plus,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { AddWebLinkDialog } from './AddWebLinkDialog';
import { useTranslation } from 'react-i18next';
import { assets, dialog, library } from '@/lib/adapters';
import {
  ATTACHMENT_ACCEPT,
  attachmentPreviewKind,
  canPreviewAttachment,
} from '@/lib/attachments/previewSupport';
import {
  addAttachmentCommand,
  beginAttachmentImportCommand,
  deleteAttachmentCommand,
  importPdfAnnotationsCommand,
  isPdfAttachment,
  saveAttachmentCommand,
} from '@/lib/commands';
import { documentImportSupported } from '@/lib/import/documentImport';
import type { Attachment } from '@/lib/schema';
import { isDemo } from '@/lib/platform/demo';
import { useAttachmentStore } from '@/lib/state/attachmentStore';
import { useUiStore } from '@/lib/state/uiStore';
import { AttachmentViewer } from './AttachmentViewer';

function AttachmentIcon({ mime }: { mime: string | null }) {
  if (mime?.startsWith('image/')) return <Image size={15} />;
  if (mime === 'application/pdf') return <FileText size={15} />;
  return <File size={15} />;
}

export function AttachmentPanel({
  noteId,
  compact = false,
}: {
  noteId: string;
  /** Set when the panel is one section of a tab rather than the whole of it:
   * the roomy centred empty state then becomes a single line, so what sits
   * below it is not pushed a screen down by a note that has no files. */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const revision = useAttachmentStore((state) => state.revision);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [linkOpen, setLinkOpen] = useState(false);
  const [mimes, setMimes] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{
    attachment: Attachment;
    blob: Blob;
    url: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [addError, setAddError] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  /**
   * How deep the drag currently is, not whether it is here.
   *
   * `dragleave` fires every time the pointer crosses into a child — the button,
   * a row, the empty state — so a boolean flickers the whole panel off and on
   * as you move across it. Counting enters against leaves has no such seam.
   */
  const dragDepth = useRef(0);
  const [dropping, setDropping] = useState(false);

  /** Files, not a selection being dragged out of the note. */
  function carriesFiles(event: DragEvent<HTMLElement>): boolean {
    return [...event.dataTransfer.types].includes('Files');
  }

  function endDrag() {
    dragDepth.current = 0;
    setDropping(false);
  }

  async function refresh() {
    const rows = await library.listAttachments(noteId);
    setAttachments(rows);
    const pairs = await Promise.all(
      rows.map(async (attachment) => [
        attachment.assetId,
        (await assets.stat(attachment.assetId))?.mime ?? 'application/octet-stream',
      ]),
    );
    setMimes(Object.fromEntries(pairs));
  }

  useEffect(() => {
    setPreview(null);
    void refresh();
    // Podcast generation can add an attachment while this already-mounted
    // panel sits behind its dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, revision]);

  useEffect(
    () => () => {
      if (preview?.url.startsWith('blob:')) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );

  async function add(files: File[]) {
    setBusy(true);
    setAddError('');
    for (const file of files) {
      const result = await addAttachmentCommand(noteId, file);
      if (!result.ok) {
        setAddError(t('editor.unsupportedAttachment'));
        continue;
      }
      // Highlights made in Preview or on an iPad come with the file (plan §5
      // item 2). The attachment stands either way; a failure is said, not hidden.
      if (!isPdfAttachment(result.value)) continue;
      const read = await importPdfAnnotationsCommand(result.value.id, noteId);
      const notice = useUiStore.getState().showStatusNotice;
      if (!read.ok) notice(t('pdf.fromFile.failed', { message: read.message }));
      else if (read.value.added > 0) {
        notice(
          t('pdf.fromFile.attached', {
            count: read.value.added,
            name: result.value.name,
          }),
        );
      }
    }
    await refresh();
    setBusy(false);
  }

  async function remove(attachment: Attachment) {
    const confirmed = await dialog.confirm(
      t('editor.deleteAttachmentConfirm', { name: attachment.name }),
      {
        title: t('editor.deleteAttachmentTitle'),
        danger: true,
      },
    );
    if (!confirmed) return;
    setDeletingId(attachment.id);
    await deleteAttachmentCommand(attachment.id);
    if (preview?.attachment.id === attachment.id) closePreview();
    if (useUiStore.getState().pdfReading?.attachment.id === attachment.id) {
      useUiStore.getState().closePdfReader();
    }
    await refresh();
    setDeletingId(null);
  }

  /** Save the original bytes where the student chooses — a lecture recording
   * above all, which otherwise lives only inside the library. */
  async function saveCopy(attachment: Attachment) {
    const outcome = await saveAttachmentCommand(attachment);
    const notice = useUiStore.getState().showStatusNotice;
    // `not_supported` is the save panel being cancelled: nothing to say.
    if (outcome.ok) {
      notice(
        outcome.value
          ? t('editor.attachmentSavedAt', { path: outcome.value })
          : t('editor.attachmentSaved'),
      );
    } else if (outcome.code !== 'not_supported') {
      notice(outcome.message);
    }
  }

  async function openPreview(attachment: Attachment) {
    if (
      attachmentPreviewKind(
        attachment.name,
        mimes[attachment.assetId] ?? 'application/octet-stream',
      ) === 'pdf'
    ) {
      useUiStore.getState().openPdfReader(attachment);
      return;
    }
    const blob = await assets.get(attachment.assetId);
    if (!blob) return;
    setPreview({ attachment, blob, url: URL.createObjectURL(blob) });
  }

  function closePreview() {
    setPreview(null);
  }

  return (
    // The pane is the drop target, not a strip inside it: someone dragging a
    // lecture handout at the Attachments tab is aiming at the tab, and a zone
    // small enough to miss is worse than no zone at all.
    <div
      className={compact ? 'nb-attachments nb-attachments--compact' : 'nb-attachments'}
      data-dropping={dropping || undefined}
      onDragEnter={(event) => {
        if (!carriesFiles(event)) return;
        dragDepth.current += 1;
        setDropping(true);
      }}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        // Without this the webview opens the file instead, which navigates away
        // from the app.
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDropping(false);
      }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        endDrag();
        const files = [...event.dataTransfer.files];
        if (files.length) void add(files);
      }}
    >
      {dropping && (
        <div className="nb-attachment-drop" aria-hidden>
          <div className="nb-attachment-drop-card">
            <span className="nb-attachment-drop-glyph">
              <Paperclip size={18} />
            </span>
            <p>{t('editor.dropAttachments')}</p>
          </div>
        </div>
      )}
      <input
        ref={input}
        hidden
        type="file"
        multiple
        accept={ATTACHMENT_ACCEPT}
        onChange={(event) => {
          void add([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
      {/* One grouped list rather than three free-standing buttons: they are
          three ways to do one thing, and stacked bordered buttons read as
          three unrelated commands competing for the top of the tab. */}
      <div
        className="nb-attachment-actions"
        role="group"
        aria-label={t('inspector.attachmentsHeading')}
      >
        <button
          type="button"
          className="nb-attachment-add"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Plus size={14} />
          {busy ? t('editor.addingAttachment') : t('editor.addAttachment')}
        </button>
        {/* Both fetch pages through Rust, which the web demo does not have. */}
        {!isDemo && (
          <>
            <button
              type="button"
              className="nb-attachment-add"
              disabled={busy}
              onClick={() => setLinkOpen(true)}
            >
              <Link2 size={14} />
              {t('editor.addLink')}
            </button>
            {/* Wikipedia sits with the other two because what it produces is an
          attachment: `attachWikipediaArticleCommand` saves the article as the
          same `.md` a web link becomes, and this is where a student comes
          looking for it afterwards. The dialog itself lives with the editor,
          which is where its other half — inserting a link into the prose —
          has to be; opening it is a one-line request to the ui store. */}
            <button
              type="button"
              className="nb-attachment-add"
              disabled={busy}
              onClick={() => useUiStore.getState().openWikipedia()}
            >
              <BookOpen size={14} />
              {t('wikipedia.menu')}
            </button>
          </>
        )}
      </div>
      <AddWebLinkDialog
        open={linkOpen}
        noteId={noteId}
        onClose={() => setLinkOpen(false)}
      />
      {addError && (
        <p className="nb-attachment-add-error" role="alert">
          {addError}
        </p>
      )}

      {attachments.length === 0 ? (
        compact ? (
          <p className="text-[12px] text-nb-text-3">{t('editor.noAttachments')}</p>
        ) : (
          <div className="nb-attachment-empty">
            <Paperclip size={18} />
            <p>{t('editor.noAttachments')}</p>
          </div>
        )
      ) : (
        <ul>
          {attachments.map((attachment) => (
            <li key={attachment.id}>
              <span className="nb-file-icon">
                <AttachmentIcon mime={mimes[attachment.assetId] ?? null} />
              </span>
              <span title={attachment.name}>{attachment.name}</span>
              {canPreviewAttachment(attachment.name, mimes[attachment.assetId] ?? '') && (
                <button
                  type="button"
                  aria-label={t('editor.previewAttachment')}
                  title={t('editor.previewAttachment')}
                  onClick={() => void openPreview(attachment)}
                >
                  <Eye size={13} />
                </button>
              )}
              {/* By name, as `slidesStore` lists them: the two must agree. */}
              {attachmentPreviewKind(attachment.name, '') === 'pdf' && (
                <button
                  type="button"
                  aria-label={t('slides.beside')}
                  title={t('slides.beside')}
                  onClick={() => useUiStore.getState().openSlides(attachment)}
                >
                  <PanelRight size={13} />
                </button>
              )}
              {documentImportSupported(attachment.name) && (
                <button
                  type="button"
                  aria-label={t('editor.convertAttachmentToNote')}
                  title={t('editor.convertAttachmentToNote')}
                  onClick={() =>
                    beginAttachmentImportCommand({ kind: 'attachment', attachment })
                  }
                >
                  <FileOutput size={13} />
                </button>
              )}
              <button
                type="button"
                aria-label={t('editor.saveAttachmentAs', { name: attachment.name })}
                title={t('editor.saveAttachment')}
                onClick={() => void saveCopy(attachment)}
              >
                <Download size={13} />
              </button>
              <button
                type="button"
                aria-label={t('common.delete')}
                title={t('common.delete')}
                disabled={deletingId === attachment.id}
                onClick={() => void remove(attachment)}
              >
                <Trash2 size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {preview && (
        <AttachmentViewer
          attachment={preview.attachment}
          blob={preview.blob}
          mime={mimes[preview.attachment.assetId] ?? 'application/octet-stream'}
          url={preview.url}
          onClose={closePreview}
        />
      )}
    </div>
  );
}
