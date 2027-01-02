/**
 * The student corrected a transcript paragraph (plan §2.1 step 7). Writes
 * nothing in the library: accepting the offer is `setCourseTermCommand`.
 */
import { library } from '@/lib/adapters';
import { isTranscriptNote, transcriptSections } from '@/lib/review/lecture';
import type { NoteDoc } from '@/lib/schema';
import { useTermOfferStore } from '@/lib/state/termOfferStore';
import { settleFix, declineTerm } from '@/lib/refusals/refusals';
import { learnFromTranscriptEdit, type TermOffer } from '@/lib/transcript/fixes';
import { compactKey } from '@/lib/transcript/vocabulary';
import { learnedScope } from '@/lib/vocabulary/learned';
import { setCourseTermCommand } from './vocabularyCommands';
import type { CommandResult } from './types';
import type { CourseTerm } from '@/lib/schema';

export async function transcriptEditedCommand(input: {
  noteId: string;
  courseId: string | null;
  doc: NoteDoc;
  before: string;
  after: string;
}): Promise<void> {
  const { noteId, courseId, doc, before, after } = input;
  // The student's own notes are anchored too, and are theirs to reword.
  const heardHere =
    isTranscriptNote(doc) ||
    transcriptSections(doc).some(({ start, end }) =>
      doc.content
        .slice(start, end)
        .some((node) => node.content?.map((part) => part.text ?? ' ').join('') === after),
    );
  if (!heardHere) return;
  const offers = learnFromTranscriptEdit(courseId, learnedScope(courseId), before, after);
  if (!offers.length || !courseId) return;
  // Curated either way is an answer already: a term of the course, or one
  // the student said never to suggest.
  const decided = new Set(
    (await library.listCourseTerms(courseId).catch(() => [])).map(({ term }) =>
      compactKey(term),
    ),
  );
  const offer = offers.find(({ key }) => !decided.has(key));
  if (offer) useTermOfferStore.setState({ offer: { ...offer, noteId } });
}

export async function acceptTermOfferCommand(
  offer: TermOffer,
): Promise<CommandResult<CourseTerm>> {
  const result = await setCourseTermCommand({
    courseId: offer.courseId,
    term: offer.term,
    status: 'accepted',
  });
  if (result.ok) {
    settleFix(offer.courseId, offer.heard, offer.key);
    useTermOfferStore.setState({ offer: null });
  }
  return result;
}

export function declineTermOfferCommand(offer: TermOffer): void {
  declineTerm(offer.courseId, offer.heard, offer.key);
  useTermOfferStore.setState({ offer: null });
}
