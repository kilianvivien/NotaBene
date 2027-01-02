/**
 * The inspector's *Related notes* (plan §4 item 7): the reads. What counts as
 * related is `lib/related/related.ts`. Writes nothing, and uses only local data.
 */
import { library } from '@/lib/adapters';
import {
  relatedExcerpt,
  keyTerms,
  MAX_RELATED,
  rankRelated,
  pruneRelated,
  type RelatedCandidate,
  type RelatedNote,
} from '@/lib/related/related';
import { isTranscriptNote } from '@/lib/review/lecture';
import type { Note } from '@/lib/schema';
import { findMentionsCommand } from './graphCommands';
import { outgoingLinkIds } from './retrievalCommands';
import { fail, ok, type CommandResult } from './types';

/** Search results worth reading in full. */
const CANDIDATE_LIMIT = 30;
/** Links worth following one step further. */
const NEIGHBOUR_LIMIT = 8;

const visible = (note: Note | null): note is Note =>
  !!note && !note.archived && !note.trashedAt && !isTranscriptNote(note.doc);

/** Both directions, as the tab above it and the graph read them. */
async function linkedIds(note: Note): Promise<Set<string>> {
  const backlinks = await library.listBacklinks(note.id);
  return new Set([
    ...outgoingLinkIds(note.doc),
    ...backlinks.map((link) => link.sourceId),
  ]);
}

export async function findRelatedCommand(
  noteId: string,
  /** Notes the student said are not related. The Links tab passes them; an
   * agent's `find_related` does not, and reads the library as it is. */
  refused: ReadonlySet<string> = new Set(),
): Promise<CommandResult<RelatedNote[]>> {
  try {
    const note = await library.getNote(noteId);
    if (!note) return fail('not_found', `no note ${noteId}`);
    // A transcript is about whatever its lecture is about, and says so in a link.
    if (isTranscriptNote(note.doc)) return ok([]);

    const linked = await linkedIds(note);
    const mentions = await library.listUnlinkedMentions(note.id);
    const shown = new Set([
      note.id,
      ...linked,
      ...mentions.map((mention) => mention.sourceId),
      ...refused,
    ]);

    const terms = keyTerms(note.title, note.doc);
    const matches = terms.length
      ? await library.searchNotes({
          text: terms.map(({ key }) => key).join(' '),
          textMatch: 'any',
          scope: 'live',
          sort: 'relevance',
          limit: CANDIDATE_LIMIT + shown.size,
        })
      : [];
    const candidates: RelatedCandidate[] = [];
    for (const match of matches) {
      if (shown.has(match.note.id) || candidates.length >= CANDIDATE_LIMIT) continue;
      const found = await library.getNote(match.note.id);
      if (!visible(found)) continue;
      candidates.push({
        noteId: found.id,
        title: found.title,
        courseId: found.courseId,
        doc: found.doc,
      });
    }
    let related = rankRelated({ courseId: note.courseId, terms }, candidates);
    // Keep an explainable lexical shortlist. A local model can prune weak
    // alternatives but never invent a reason or remove an explicit link.
    if (related.length > 1 && library.relatedSimilarity) {
      const excerpts = related.map((row) => {
        const candidate = candidates.find((c) => c.noteId === row.noteId)!;
        return relatedExcerpt(candidate.title, candidate.doc);
      });
      const scores = await library
        .relatedSimilarity([relatedExcerpt(note.title, note.doc), ...excerpts])
        .catch(() => []);
      related = pruneRelated(related, scores);
    }

    // Two notes can say the same thing and share no telling word.
    const close = (await library.relatedByMeaning?.(note.id).catch(() => [])) ?? [];
    for (const row of close) {
      if (related.length >= MAX_RELATED) break;
      if (shown.has(row.noteId) || related.some((known) => known.noteId === row.noteId))
        continue;
      related.push(row);
    }

    // One link away from something this note is linked with.
    const listed = new Set([...shown, ...related.map((row) => row.noteId)]);
    for (const id of [...linked].slice(0, NEIGHBOUR_LIMIT)) {
      if (related.length >= MAX_RELATED) break;
      const between = await library.getNote(id);
      if (!visible(between)) continue;
      for (const neighbour of await linkedIds(between)) {
        if (related.length >= MAX_RELATED || listed.has(neighbour)) continue;
        listed.add(neighbour);
        const found = await library.getNote(neighbour);
        if (!visible(found)) continue;
        related.push({
          noteId: found.id,
          title: found.title,
          courseId: found.courseId,
          terms: [],
          via: between.title,
        });
      }
    }
    return ok(related);
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
}

/** Why a note is in `find_related`'s answer (plan §5 item 1). */
export type RelatedReason =
  | 'links_to'
  | 'linked_from'
  | 'mentions'
  | 'mentioned_by'
  | 'shares_terms'
  | 'close_in_meaning'
  | 'linked_via';

export interface RelatedToolRow {
  noteId: string;
  title: string;
  courseId: string | null;
  reason: RelatedReason;
  /** For `shares_terms`: the shared words, the most telling first. */
  terms?: string[];
  /** For `linked_via`: the note both are linked with. */
  via?: string;
}

export interface RelatedToolInput {
  noteId: string;
  /** Keep only rows in this course — a course-scoped run's view. */
  courseId?: string;
  /** Keep only rows among these notes — a selection-scoped run's view. */
  noteIds?: string[];
  limit?: number;
}

/**
 * `find_related` for the agent and MCP: everything the Links tab shows about a
 * note, in one read, each row with its reason.
 *
 * The inspector splits this over three lists because it draws them; a model
 * does not see the tab, so links and mentions come first here, as facts, and
 * the inspector's *Related notes* (with its own cut-off) after them. Nothing
 * is written or sent to a provider.
 */
export async function findRelatedForToolCommand(input: RelatedToolInput): Promise<
  CommandResult<{
    noteId: string;
    title: string;
    related: RelatedToolRow[];
    total: number;
  }>
> {
  try {
    const note = await library.getNote(input.noteId);
    if (!note || note.trashedAt) return fail('not_found', `no note ${input.noteId}`);

    const rows: RelatedToolRow[] = [];
    const seen = new Set<string>([note.id]);
    const titles = new Map<string, Note | null>();
    const live = async (id: string): Promise<Note | null> => {
      if (!titles.has(id)) {
        const found = await library.getNote(id);
        titles.set(id, found && !found.archived && !found.trashedAt ? found : null);
      }
      return titles.get(id) ?? null;
    };
    const push = async (id: string, reason: RelatedReason) => {
      if (seen.has(id)) return;
      const found = await live(id);
      if (!found) return;
      seen.add(id);
      rows.push({
        noteId: found.id,
        title: found.title,
        courseId: found.courseId,
        reason,
      });
    };

    for (const id of outgoingLinkIds(note.doc)) await push(id, 'links_to');
    for (const link of await library.listBacklinks(note.id))
      await push(link.sourceId, 'linked_from');

    const mentions = await findMentionsCommand({ noteIds: [note.id], limit: 500 });
    if (!mentions.ok) return mentions;
    for (const mention of mentions.value.mentions) {
      if (mention.sourceId === note.id) await push(mention.targetId, 'mentions');
      else await push(mention.sourceId, 'mentioned_by');
    }

    const related = await findRelatedCommand(note.id);
    if (!related.ok) return related;
    for (const row of related.value) {
      if (seen.has(row.noteId)) continue;
      seen.add(row.noteId);
      rows.push(
        row.close
          ? {
              noteId: row.noteId,
              title: row.title,
              courseId: row.courseId,
              reason: 'close_in_meaning',
            }
          : row.via
            ? {
                noteId: row.noteId,
                title: row.title,
                courseId: row.courseId,
                reason: 'linked_via',
                via: row.via,
              }
            : {
                noteId: row.noteId,
                title: row.title,
                courseId: row.courseId,
                reason: 'shares_terms',
                terms: row.terms,
              },
      );
    }

    const wanted = input.noteIds ? new Set(input.noteIds) : null;
    const kept = rows.filter(
      (row) =>
        (input.courseId === undefined || row.courseId === input.courseId) &&
        (!wanted || wanted.has(row.noteId)),
    );
    return ok({
      noteId: note.id,
      title: note.title,
      related: kept.slice(0, input.limit ?? 30),
      total: kept.length,
    });
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
}
