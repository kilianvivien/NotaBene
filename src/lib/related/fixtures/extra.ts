/**
 * Notes the labelled corpus lacks — a transcript note, an appended
 * transcript with code and mathematics, and wiki links both ways — for the
 * parity fixtures (`parity.json`, `tools.json`). Not labelled: the floors
 * are measured without them.
 */
import type { DocNode } from '@/lib/schema';
import type { RelatedCandidate } from '../related';

const p = (text: string, attrs?: DocNode['attrs']): DocNode => ({
  type: 'paragraph',
  ...(attrs ? { attrs } : {}),
  content: [{ type: 'text', text }],
});
const said = (text: string) =>
  p(text, { audioAnchor: { recordingId: 'rec', offsetMs: 1_000 } });

export const EXTRA: RelatedCandidate[] = [
  {
    noteId: 'transcript',
    title: 'Transcription — Séminaire',
    courseId: 'biology',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Transcription de ' },
            { type: 'wikiLink', attrs: { title: 'Seminar', noteId: 'appended' } },
          ],
        },
        said('Glycolysis and the mitochondrion make pyruvate.'),
      ],
    },
  },
  {
    noteId: 'appended',
    title: 'Seminar — Pyruvate',
    courseId: 'biology',
    doc: {
      type: 'doc',
      content: [
        p('Essay due Friday on Pyruvate oxidation and Mitochondria.'),
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'Transcript' }],
        },
        p('3:00 · English'),
        said('Glycolysis and the mitochondrion make pyruvate.'),
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'After class' }],
        },
        p('Les théorèmes et les intégrales, SN2 en L2, pH et TP. Ⅷ ΟΔΟΣ Straße 1789.'),
        { type: 'codeBlock', content: [{ type: 'text', text: 'mitochondria pyruvate' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Energy ' },
            { type: 'math', attrs: { latex: '\\Delta G = -nFE' } },
            { type: 'hardBreak' },
            {
              type: 'wikiLink',
              attrs: {
                title: 'Respiration',
                label: 'cell respiration',
                noteId: 'respiration',
              },
            },
            { type: 'text', text: ' and chemiosmosis 🧪 gradients.' },
          ],
        },
      ],
    },
  },
];
