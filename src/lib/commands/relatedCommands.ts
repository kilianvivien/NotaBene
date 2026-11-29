/**
 * The inspector's *Related notes* (plan §4 item 7): the reads. What counts as
 * related is `lib/related/related.ts`. Writes nothing, and calls no model.
 */
import { library } from '@/lib/adapters';
import {
  keyTerms,
  MAX_RELATED,
  rankRelated,
  type RelatedCandidate,
  type RelatedNote,
} from '@/lib/related/related';
import { isTranscriptNote } from '@/lib/review/lecture';
import type { Note } from '@/lib/schema';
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
    const related = rankRelated({ courseId: note.courseId, terms }, candidates);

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
