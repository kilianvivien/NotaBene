import { z } from 'zod';
import { ImportWarningSchema } from './importedDocument';
import { NoteDocSchema, TAG_NAMESPACES } from './schema';

/**
 * What the import readers and planner in `notabene-core` answer (plan §7
 * item 2). Parsed like anything else that crosses a boundary: the folder
 * reader's answer comes over IPC from Rust, and the rest from WASM.
 */

export const SourceTagSchema = z.object({
  namespace: z.enum(TAG_NAMESPACES).nullable(),
  name: z.string().min(1),
});

export const SourceSkipSchema = z.object({ path: z.string(), reason: z.string() });

/** One Markdown file, converted: `convertMarkdownNote`. Dates are the
 * frontmatter's own strings, most preferred first; the webview decides which
 * of them is a date. */
export const ConvertedSourceNoteSchema = z.object({
  title: z.string(),
  markdown: z.string(),
  tags: z.array(SourceTagSchema),
  aliases: z.array(z.string()),
  createdCandidates: z.array(z.string()),
  updatedCandidates: z.array(z.string()),
  attachments: z.array(z.object({ key: z.string(), reference: z.string() })),
  warnings: z.array(ImportWarningSchema),
});

export const FolderSourceNoteSchema = ConvertedSourceNoteSchema.omit({
  attachments: true,
}).extend({
  sourceKey: z.string(),
  displayPath: z.string(),
  folders: z.array(z.string()),
  fileCreatedAt: z.string().nullable(),
  fileUpdatedAt: z.string().nullable(),
  /** `path` is the picture's place in the folder. */
  attachments: z.array(z.object({ key: z.string(), path: z.string() })),
});

export const FolderSourceScanSchema = z.object({
  notes: z.array(FolderSourceNoteSchema),
  skipped: z.array(SourceSkipSchema),
  warnings: z.array(ImportWarningSchema),
});
export type FolderSourceScan = z.infer<typeof FolderSourceScanSchema>;

export const CorePlanSchema = z.object({
  sourceId: z.string(),
  label: z.string(),
  notes: z.array(
    z.object({
      sourceIndex: z.number().int().nonnegative(),
      importKey: z.string(),
      noteId: z.string().min(1),
      existingId: z.string().nullable(),
      baseUpdatedAt: z.string().nullable(),
      title: z.string(),
      renamed: z.boolean(),
      status: z.enum(['new', 'changed', 'unchanged']),
      action: z.enum(['create', 'update', 'skip']),
      editedSinceImport: z.boolean(),
      doc: NoteDocSchema,
      plainText: z.string(),
    }),
  ),
  skipped: z.array(SourceSkipSchema),
  warnings: z.array(ImportWarningSchema),
  folders: z.array(z.string()),
  tags: z.array(SourceTagSchema),
  counts: z.object({
    new: z.number().int(),
    changed: z.number().int(),
    unchanged: z.number().int(),
    create: z.number().int(),
    update: z.number().int(),
    skip: z.number().int(),
    renamed: z.number().int(),
    editedSinceImport: z.number().int(),
    images: z.number().int(),
  }),
});
