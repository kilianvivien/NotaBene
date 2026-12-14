import { assets, library } from '@/lib/adapters';
import { mergeForeignAnnotations, type AnnotationMerge } from '@/lib/pdf/annotationMerge';
import {
  readForeignAnnotations,
  type ForeignReadResult,
} from '@/lib/pdf/foreignAnnotations';
import { insertPdfExcerpt } from '@/editor/commandBridge';
import {
  AttachmentSchema,
  PdfAnnotationSchema,
  type Attachment,
  newId,
  type PdfAnnotation,
} from '@/lib/schema';
import { withNoteWrite } from '@/lib/notes/writeQueue';
import { invalidateAttachments } from '@/lib/state/libraryChanges';
import { storeAssetCommand } from './assetCommands';
import { fail, ok, type CommandResult } from './types';

const currentAttachment = async (id: string, noteId: string) =>
  (await library.listAttachments(noteId)).find((entry) => entry.id === id);

/**
 * Change an attachment's highlights as they are now, rather than as the caller
 * last saw them: a highlight import can land while the reader is open, and
 * saving the reader's own list would undo it.
 */
export async function updatePdfAnnotationsCommand(
  attachmentId: string,
  noteId: string,
  change: (annotations: PdfAnnotation[]) => PdfAnnotation[],
): Promise<CommandResult<Attachment>> {
  try {
    // Queued under the attachment's id, like a note's writes under the note's.
    return await withNoteWrite(attachmentId, async () => {
      const latest = await currentAttachment(attachmentId, noteId);
      if (!latest) return fail('not_found', `no attachment ${attachmentId}`);
      return savePdfAnnotationsCommand(latest, change(latest.annotations));
    });
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

export async function savePdfAnnotationsCommand(
  attachment: Attachment,
  annotations: PdfAnnotation[],
  expected = attachment,
): Promise<CommandResult<Attachment>> {
  const parsed = AttachmentSchema.safeParse({ ...attachment, annotations });
  if (!parsed.success) {
    return fail('invalid_input', 'invalid PDF annotations', parsed.error.issues);
  }
  try {
    if (!(await library.saveAnnotations(expected, parsed.data)))
      return fail('conflict', 'the attachment changed during editing');
    invalidateAttachments();
    return ok(parsed.data);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

export function extractPdfAnnotationCommand(
  attachment: Attachment,
  annotation: PdfAnnotation,
): CommandResult<void> {
  const parsed = PdfAnnotationSchema.safeParse(annotation);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid PDF annotation', parsed.error.issues);
  }
  const inserted = insertPdfExcerpt({
    attachmentId: attachment.id,
    annotationId: parsed.data.id,
    sourceName: attachment.name,
    page: parsed.data.page,
    text: parsed.data.text,
    comment: parsed.data.comment,
  });
  return inserted
    ? ok(undefined)
    : fail('not_supported', 'open a note before extracting a PDF highlight');
}

export interface PdfAnnotationImport extends Omit<
  AnnotationMerge,
  'annotations' | 'importedAnnotationKeys' | 'changed'
> {
  attachment: Attachment;
  /** Highlights over no readable text, which could not be imported. */
  unreadable: number;
}

export const isPdfAttachment = (attachment: Pick<Attachment, 'name' | 'url'>) =>
  attachment.url === null && /\.pdf$/i.test(attachment.name);

/**
 * Merge what was read into the attachment as it is *now*. Reading a long PDF
 * takes seconds, and a highlight drawn meanwhile must not be overwritten.
 */
function mergeRead(
  attachment: Attachment,
  read: ForeignReadResult,
  assetId: string,
): Promise<CommandResult<PdfAnnotationImport>> {
  return withNoteWrite(attachment.id, async () => {
    const latest = await currentAttachment(attachment.id, attachment.noteId);
    if (!latest) return fail('not_found', `no attachment ${attachment.id}`);
    // The file was replaced while the old one was being read.
    if (latest.assetId !== attachment.assetId)
      return fail('conflict', 'the PDF was replaced while it was being read');
    const merged = mergeForeignAnnotations(
      latest.annotations,
      latest.importedAnnotationKeys,
      read.annotations,
      new Date().toISOString(),
      newId,
    );
    let saved = latest;
    if (merged.changed || assetId !== latest.assetId) {
      const written = await savePdfAnnotationsCommand(
        { ...latest, assetId, importedAnnotationKeys: merged.importedAnnotationKeys },
        merged.annotations,
        latest,
      );
      if (!written.ok) return written;
      saved = written.value;
    }
    return ok({
      attachment: saved,
      added: merged.added,
      updated: merged.updated,
      removed: merged.removed,
      kept: merged.kept,
      dismissed: merged.dismissed,
      unreadable: read.unreadable,
    });
  });
}

/**
 * Highlights made elsewhere (plan §5 item 2): read the file's own annotation
 * dictionary and merge it into the attachment's highlights, by the rules in
 * `core/src/annotations.rs`. Writes only when something changed, so running
 * it twice on the same file is a no-op.
 */
export async function importPdfAnnotationsCommand(
  attachmentId: string,
  noteId: string,
  signal?: AbortSignal,
): Promise<CommandResult<PdfAnnotationImport>> {
  try {
    const attachment = await currentAttachment(attachmentId, noteId);
    if (!attachment) return fail('not_found', `no attachment ${attachmentId}`);
    if (!isPdfAttachment(attachment))
      return fail('not_supported', 'not a PDF attachment');
    const bytes = await assets.get(attachment.assetId);
    if (!bytes) return fail('not_found', 'attachment data is missing');
    const read = await readForeignAnnotations(bytes, signal);
    return await mergeRead(attachment, read, attachment.assetId);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return fail('cancelled', 'cancelled');
    }
    return fail('invalid_input', error instanceof Error ? error.message : String(error));
  }
}

/**
 * Refresh a PDF from a newer copy of the same file — the one the student went
 * on annotating in Preview — then import its highlights. The attachment keeps
 * its id and its NotaBene highlights; only the bytes change.
 */
export async function replacePdfFileCommand(
  attachment: Attachment,
  file: File,
): Promise<CommandResult<PdfAnnotationImport>> {
  if (!isPdfAttachment(attachment) || !/\.pdf$/i.test(file.name)) {
    return fail('not_supported', 'only a PDF can replace a PDF');
  }
  try {
    const latest = await currentAttachment(attachment.id, attachment.noteId);
    if (!latest) return fail('not_found', `no attachment ${attachment.id}`);
    // Read before anything is stored: a file that cannot be read must leave
    // the attachment on the one that can.
    const read = await readForeignAnnotations(file);
    const stored = await storeAssetCommand(file);
    if (!stored.ok) return stored;
    return await mergeRead(latest, read, stored.value.id);
  } catch (error) {
    return fail('invalid_input', error instanceof Error ? error.message : String(error));
  }
}
