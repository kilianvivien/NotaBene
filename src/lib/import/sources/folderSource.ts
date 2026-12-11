/**
 * A folder of Markdown files — the reference reader, and the base of Obsidian.
 *
 * The two differ only in how forgiving they are about where a picture or a
 * note lives. A plain folder means what it says: a relative path, or a path
 * from the folder's root. Obsidian also finds `![[figure.png]]` and `[[Week 4]]`
 * by name anywhere in the vault, preferring the shallowest match — which is
 * what Obsidian itself does, so a vault imports the way it looked.
 *
 * Walking, reading and converting is the core's folder reader
 * (`notabene_core::sources::folder`, plan §7 item 2), which the desktop build
 * runs natively in one call: a vault no longer crosses IPC file by file. Its
 * answer is parsed here like anything else that crosses a boundary, and
 * pictures are read only when the import stores them.
 */
import type { FolderImportAdapter } from '@/lib/adapters';
import { FolderSourceScanSchema, LIBRARY_BOUNDS, overBounds } from '@/lib/schema';
import { basename, firstDate, imageMime } from './markdownNote';
import {
  throwIfAborted,
  warn,
  type ScanOptions,
  type SourceAttachment,
  type SourceId,
  type SourceImporter,
  type SourceScan,
  type SourceSkip,
} from './SourceImporter';

export function createFolderSource(
  id: Extract<SourceId, 'markdownFolder' | 'obsidian'>,
  adapter: () => FolderImportAdapter,
): SourceImporter {
  const flavour = id === 'obsidian' ? 'obsidian' : 'markdown';

  return {
    id,
    root: 'folder',
    available: () => adapter().supported,
    async scan(root: string | null, options: ScanOptions = {}): Promise<SourceScan> {
      if (!root) throw new Error('a folder is required');
      const folder = adapter();
      const read = await folder.readNotes(root, flavour, options);
      throwIfAborted(options.signal);
      const excess = overBounds(read.scan, LIBRARY_BOUNDS);
      if (excess) throw new Error(`invalid:folder scan has ${excess}`);
      const scan = FolderSourceScanSchema.parse(read.scan);

      const skipped: SourceSkip[] = [
        ...read.skipped.map((skip) => ({ ...skip })),
        ...scan.skipped,
      ];
      const warnings: SourceScan['warnings'] = [...scan.warnings];
      if (read.truncated) warn(warnings, 'scanTruncated');

      // One object per picture, however many notes use it.
      const attachmentCache = new Map<string, SourceAttachment>();
      const attachment = (path: string): SourceAttachment => {
        const cached = attachmentCache.get(path);
        if (cached) return cached;
        const created: SourceAttachment = {
          key: path,
          name: basename(path),
          async load() {
            const bytes = (await folder.readBytes(root, [path])).get(path);
            if (!bytes) throw new Error(`not_found:${path}`);
            return new Blob([bytes], { type: imageMime(path) });
          },
        };
        attachmentCache.set(path, created);
        return created;
      };

      return {
        label: basename(read.root) || read.root,
        notes: scan.notes.map((note) => ({
          sourceKey: note.sourceKey,
          displayPath: note.displayPath,
          title: note.title,
          markdown: note.markdown,
          folders: note.folders,
          tags: note.tags,
          aliases: note.aliases,
          createdAt: firstDate(note.createdCandidates) ?? note.fileCreatedAt ?? undefined,
          updatedAt: firstDate(note.updatedCandidates) ?? note.fileUpdatedAt ?? undefined,
          attachments: new Map(
            note.attachments.map(({ key, path }) => [key, attachment(path)]),
          ),
          warnings: note.warnings,
        })),
        skipped,
        warnings,
      };
    },
  };
}
