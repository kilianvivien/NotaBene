import { assets, library } from '@/lib/adapters';
import { mergeForeignAnnotations, type AnnotationMerge } from '@/lib/pdf/annotationMerge';
import { readForeignAnnotations } from '@/lib/pdf/foreignAnnotations';
import { insertPdfExcerpt } from '@/editor/commandBridge';
import {
  AttachmentSchema,
  PdfAnnotationSchema,
  type Attachment,
  newId,
  type PdfAnnotation,
} from '@/lib/schema';
import { attachmentsChanged } from '@/lib/state/attachmentStore';
import { storeAssetCommand } from './assetCommands';
import { fail, ok, type CommandResult } from './types';

export async function savePdfAnnotationsCommand(
  attachment: Attachment,
  annotations: PdfAnnotation[],
): Promise<CommandResult<Attachment>> {
  const parsed = AttachmentSchema.safeParse({ ...attachment, annotations });
  if (!parsed.success) {
    return fail('invalid_input', 'invalid PDF annotations', parsed.error.issues);
  }
  try {
    await library.upsertAttachment(parsed.data);
    attachmentsChanged();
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
 * Highlights made elsewhere (plan §5 item 2): read the file's own annotation
 * dictionary and merge it into the attachment's highlights, by the rules in
 * `lib/pdf/annotationMerge.ts`. Writes only when something changed, so running
 * it twice on the same file is a no-op.
 */
export async function importPdfAnnotationsCommand(
  attachmentId: string,
  noteId: string,
  signal?: AbortSignal,
): Promise<CommandResult<PdfAnnotationImport>> {
  try {
    // Read fresh: a highlight drawn in the reader since the caller's copy
    // must not be overwritten by it.
    const attachment = (await library.listAttachments(noteId)).find(
      (entry) => entry.id === attachmentId,
    );
    if (!attachment) return fail('not_found', `no attachment ${attachmentId}`);
    if (!isPdfAttachment(attachment))
      return fail('not_supported', 'not a PDF attachment');
    const bytes = await assets.get(attachment.assetId);
    if (!bytes) return fail('not_found', 'attachment data is missing');

    const read = await readForeignAnnotations(bytes, signal);
    const now = new Date().toISOString();
    const merged = mergeForeignAnnotations(
      attachment.annotations,
      attachment.importedAnnotationKeys,
      read.annotations,
      now,
      newId,
    );
    let saved = attachment;
    if (merged.changed) {
      const written = await savePdfAnnotationsCommand(
        { ...attachment, importedAnnotationKeys: merged.importedAnnotationKeys },
        merged.annotations,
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
  const stored = await storeAssetCommand(file);
  if (!stored.ok) return stored;
  const latest = (await library.listAttachments(attachment.noteId)).find(
    (entry) => entry.id === attachment.id,
  );
  if (!latest) return fail('not_found', `no attachment ${attachment.id}`);
  const parsed = AttachmentSchema.safeParse({ ...latest, assetId: stored.value.id });
  if (!parsed.success)
    return fail('invalid_input', 'invalid attachment', parsed.error.issues);
  try {
    await library.upsertAttachment(parsed.data);
    attachmentsChanged();
  } catch (error) {
    return fail('storage_failed', String(error));
  }
  return importPdfAnnotationsCommand(attachment.id, attachment.noteId);
}
