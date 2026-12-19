/**
 * Frozen pre-migration results for both native and WASM builds. Regenerate
 * only after deliberate rule changes with NB_GENERATE_PARITY=1.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { markdownToDoc } from '@/editor/markdown';
import { outgoingLinkIds } from '@/lib/commands/retrievalCommands';
import { isTranscriptNote } from '@/lib/review/lecture';
import type { NoteDoc } from '@/lib/schema';
import { RELATED_FIXTURES } from './fixtures';
import { EXTRA } from './fixtures/extra';
import { keyTerms, rankRelated, relatedExcerpt, type RelatedCandidate } from './related';

const FIXTURE = join(process.cwd(), 'src/lib/related/fixtures/parity.json');

function corpus(): RelatedCandidate[] {
  return [
    ...RELATED_FIXTURES.map(({ id, course, title, markdown }) => ({
      noteId: id,
      title,
      courseId: course,
      doc: markdownToDoc(markdown) as NoteDoc,
    })),
    ...EXTRA,
  ];
}

it('matches the original TypeScript corpus through the WASM boundary', () => {
  const notes = corpus();
  const labels = new Map(RELATED_FIXTURES.map((fixture) => [fixture.id, fixture]));
  const fixture = {
    notes: notes.map((note) => {
      const terms = keyTerms(note.title, note.doc);
      const others = notes.filter((other) => other.noteId !== note.noteId);
      return {
        id: note.noteId,
        title: note.title,
        courseId: note.courseId,
        doc: note.doc,
        terms: terms.map(({ key, text, weight }) => [key, text, weight]),
        excerpt: relatedExcerpt(note.title, note.doc),
        transcript: isTranscriptNote(note.doc),
        links: outgoingLinkIds(note.doc),
        ranked: rankRelated({ courseId: note.courseId, terms }, others).map((row) => [
          row.noteId,
          row.terms,
        ]),
        // The labels, for the native measurement on SQLite. Never tune on `held`.
        // `null` for the edge cases parity adds, which are not in the corpus.
        related: labels.get(note.noteId)?.related ?? null,
        held: labels.get(note.noteId)?.held ?? false,
      };
    }),
  };
  if (process.env.NB_GENERATE_PARITY) {
    writeFileSync(FIXTURE, `${JSON.stringify(fixture)}\n`);
  }
  expect(JSON.parse(readFileSync(FIXTURE, 'utf8'))).toEqual(fixture);
});
