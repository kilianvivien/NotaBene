/**
 * What an import would do, decided before anything is written.
 *
 * Pure: it takes a scan and a snapshot of the library and returns a plan, so
 * the preview is exactly what the apply step will do, and every rule here is
 * testable without a store. Four decisions live here, written once for every
 * reader:
 *
 * 1. **Which notes were imported before.** `importKey` is `{source}:{key}`,
 *    so a second import of the same vault finds last week's notes and offers
 *    update, skip or duplicate — never a silent second copy.
 * 2. **Titles stay unique.** A bare `[[Week 4]]` resolves to the first note of
 *    that title (`resolve_wiki_title_in`, `LIMIT 1`), so two imported notes
 *    called "Week 4" — or one colliding with a note already in the library —
 *    would make links land on the wrong one. The shallower note keeps the
 *    title, which is Obsidian's own tie-break; the other gains its folder.
 * 3. **Links get ids before the notes exist.** New notes are given their ids
 *    here, so a link to a note in the same batch carries its id from the
 *    start and never depends on a title lookup at all.
 * 4. **Changed or not.** The note's text is compared, not a stored hash — one
 *    fewer persisted field, and it cannot drift from what the note holds.
 *
 * The rules are `notabene_core::sources::plan` (plan §7 item 2). This module
 * hands it the scan and the library snapshot, parses its answer through the
 * contract, and puts each planned note back with the source note it came
 * from — whose pictures load from the reader that found them.
 */
import type { ImportedNoteRef, NoteTitle } from '@/lib/adapters';
import { corePlanSourceImport } from '@/lib/core';
import {
  CorePlanSchema,
  newId as mintId,
  type ImportWarning,
  type NoteDoc,
} from '@/lib/schema';
import type {
  SourceId,
  SourceNote,
  SourceScan,
  SourceSkip,
  SourceTag,
} from './SourceImporter';

/** What to do with a note this source imported before. */
export type ExistingPolicy = 'update' | 'skip' | 'duplicate';

export type PlannedStatus = 'new' | 'changed' | 'unchanged';

export interface PlannedNote {
  source: SourceNote;
  importKey: string;
  /** The id the note will have: freshly minted, or the existing note's. */
  noteId: string;
  /** The note an earlier import wrote, if there is one. */
  existingId: string | null;
  /** Durable revision shown in this preview. */
  baseUpdatedAt: string | null;
  title: string;
  /** The title was changed to keep it unique. */
  renamed: boolean;
  status: PlannedStatus;
  action: 'create' | 'update' | 'skip';
  /** The existing note was edited in NotaBene after it was imported, so an
   * update replaces that work (version history keeps it). */
  editedSinceImport: boolean;
  doc: NoteDoc;
  plainText: string;
}

export interface ImportPlan {
  sourceId: SourceId;
  label: string;
  notes: PlannedNote[];
  skipped: SourceSkip[];
  /** The source's own warnings plus every note's, summed per code. */
  warnings: ImportWarning[];
  /** Distinct outermost folders, for the mapping preview. */
  folders: string[];
  tags: SourceTag[];
  counts: {
    new: number;
    changed: number;
    unchanged: number;
    create: number;
    update: number;
    skip: number;
    renamed: number;
    editedSinceImport: number;
    images: number;
  };
}

export interface PlanContext {
  sourceId: SourceId;
  /** What `listImportedNotes('{sourceId}:')` returned. */
  imported: ImportedNoteRef[];
  titles: NoteTitle[];
  existing: ExistingPolicy;
  newId?: () => string;
}

export function importKeyFor(sourceId: SourceId, note: SourceNote): string {
  return `${sourceId}:${note.sourceKey}`;
}

export function planSourceImport(scan: SourceScan, context: PlanContext): ImportPlan {
  const plan = CorePlanSchema.parse(
    corePlanSourceImport(
      {
        label: scan.label,
        notes: scan.notes.map((note) => ({
          sourceKey: note.sourceKey,
          displayPath: note.displayPath,
          title: note.title,
          markdown: note.markdown,
          folders: note.folders,
          tags: note.tags,
          aliases: note.aliases,
          attachments: [...note.attachments.values()].map((attachment) => attachment.key),
          warnings: note.warnings,
        })),
        skipped: scan.skipped,
        warnings: scan.warnings,
      },
      {
        sourceId: context.sourceId,
        imported: context.imported,
        titles: context.titles,
        existing: context.existing,
      },
      context.newId ?? mintId,
    ),
  );
  return {
    sourceId: context.sourceId,
    label: plan.label,
    notes: plan.notes.map(({ sourceIndex, ...planned }) => {
      const source = scan.notes[sourceIndex];
      if (!source) throw new Error(`invalid:plan names note ${sourceIndex}`);
      return { ...planned, source };
    }),
    skipped: plan.skipped,
    warnings: plan.warnings,
    folders: plan.folders,
    tags: plan.tags,
    counts: plan.counts,
  };
}
