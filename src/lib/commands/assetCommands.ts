import type { RecordCommand } from '@/lib/adapters/library/wire.generated';
import { assets, dialog, exporter, library } from '@/lib/adapters';
import { canPreviewAttachment } from '@/lib/attachments/previewSupport';
import { documentImportSupported } from '@/lib/import/documentImport';
import { AttachmentSchema, newId, type Asset, type Attachment } from '@/lib/schema';
import { optimizeImage } from '@/lib/images/optimize';
import { invalidateAttachments } from '@/lib/state/libraryChanges';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { fail, ok, type CommandResult } from './types';

export async function storeAssetCommand(blob: Blob): Promise<CommandResult<Asset>> {
  try {
    return ok(await assets.put(blob, { mime: blob.type || 'application/octet-stream' }));
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

/**
 * Store an image that is going into a note's body, optimised under the
 * student's setting. Attachments do not come through here: an attachment is
 * the original file, and Save hands those exact bytes back.
 */
export async function storeImageCommand(blob: Blob): Promise<CommandResult<Asset>> {
  const setting = useSettingsStore.getState().settings.imageOptimization;
  return storeAssetCommand(await optimizeImage(blob, setting));
}

export async function addAttachmentCommand(
  noteId: string,
  file: File,
): Promise<CommandResult<Attachment>> {
  if (
    !canPreviewAttachment(file.name, file.type) &&
    !documentImportSupported(file.name)
  ) {
    return fail('invalid_input', 'unsupported attachment format');
  }
  const stored = await storeAssetCommand(file);
  if (!stored.ok) return stored;

  return attach(newId(), noteId, stored.value.id, file.name);
}

/** Point another note at the same immutable asset bytes. `id` lets a caller
 * that must name the copy before it exists — a transcript's anchors — mint
 * it first. */
export async function copyAttachmentCommand(
  attachment: Attachment,
  noteId: string,
  id: string = newId(),
): Promise<CommandResult<Attachment>> {
  return attach(id, noteId, attachment.assetId, attachment.name, attachment);
}

async function attach(
  id: string,
  noteId: string,
  assetId: string,
  name: string,
  source?: Attachment,
): Promise<CommandResult<Attachment>> {
  return saveAttachment({
    kind: 'attach',
    id,
    noteId,
    assetId,
    name,
    source: source ?? null,
    url: null,
    fetched: false,
  });
}

export async function saveAttachment(
  command: Extract<RecordCommand, { kind: 'attach' | 'refreshLink' }>,
): Promise<CommandResult<Attachment>> {
  if (
    !command.id ||
    !command.assetId ||
    !command.name ||
    !AttachmentSchema.shape.url.safeParse(command.url).success ||
    (command.kind === 'attach' &&
      (!command.noteId ||
        (command.source !== null && !AttachmentSchema.safeParse(command.source).success)))
  )
    return fail('invalid_input', 'invalid attachment');
  try {
    const result = await library.recordCommand(command);
    if (result.kind !== 'attachment')
      return fail('storage_failed', 'unexpected attachment response');
    const parsed = AttachmentSchema.safeParse(result.value);
    if (!parsed.success)
      return fail('storage_failed', 'invalid attachment response', parsed.error.issues);
    invalidateAttachments();
    return ok(parsed.data);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

export async function deleteAttachmentCommand(
  attachmentId: string,
): Promise<CommandResult<void>> {
  try {
    await library.deleteAttachment(attachmentId);
    invalidateAttachments();
    return ok(undefined);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

/** Write the original attachment bytes to a user-chosen path. */
export async function saveAttachmentCommand(
  attachment: Attachment,
  destination?: string,
): Promise<CommandResult<string | undefined>> {
  const extension = attachment.name.includes('.')
    ? attachment.name.split('.').pop()?.toLowerCase()
    : undefined;
  const target =
    destination ??
    (await dialog.saveFile({
      defaultPath: attachment.name,
      filters: extension
        ? [{ name: extension.toUpperCase(), extensions: [extension] }]
        : undefined,
    }));
  if (!target) return fail('not_supported', 'save cancelled');

  try {
    const blob = await assets.get(attachment.assetId);
    if (!blob) return fail('not_found', 'attachment data is missing');
    const result = await exporter.write({
      format: 'attachment',
      destination: target,
      suggestedName: attachment.name,
      files: [{ path: attachment.name, contents: blob }],
    });
    return result.ok
      ? ok(result.path)
      : fail('storage_failed', result.error ?? 'attachment export failed');
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}
