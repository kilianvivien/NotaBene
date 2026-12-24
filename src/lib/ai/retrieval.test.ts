import { describe, expect, it } from 'vitest';
import type { NoteDoc, TranscriptWord } from '@/lib/schema';
import { transcriptBlocks } from '@/lib/transcript/document';
import { docToMarkdown } from '@/editor/markdown';
import { MARKER_CHARS } from './citations';
import { estimateTokens, MAX_INPUT_TOKENS } from './client';
import {
  fuseCandidates,
  headingSectionWindow,
  packSources,
  sourceBudget,
  MAX_SOURCES,
  type AnchorNote,
  type Candidate,
} from './retrieval';

function paragraphs(...texts: string[]): NoteDoc {
  return {
    type: 'doc',
    content: texts.map((text) => ({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })),
  };
}

function sectioned(...sections: [heading: string, body: string][]): NoteDoc {
  return {
    type: 'doc',
    content: sections.flatMap(([heading, body]) => [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: heading }],
      },
      { type: 'paragraph', content: [{ type: 'text', text: body }] },
    ]),
  };
}

function candidate(overrides: Partial<Candidate> & { noteId: string }): Candidate {
  return {
    title: overrides.noteId,
    courseId: null,
    updatedAt: '2026-07-01T00:00:00.000Z',
    score: 0,
    linked: false,
    ...overrides,
  };
}

const anchor: AnchorNote = {
  noteId: 'anchor',
  title: 'Open note',
  courseId: 'course-1',
  doc: paragraphs('the note the student has open'),
};

describe('fuseCandidates', () => {
  it('never ranks the anchor — it is not competing', () => {
    const fused = fuseCandidates(
      [
        candidate({ noteId: 'anchor', score: 99 }),
        candidate({ noteId: 'other', score: 1 }),
      ],
      'anchor',
    );
    expect(fused.map((entry) => entry.noteId)).toEqual(['other']);
  });

  it('puts the stronger text match first', () => {
    const fused = fuseCandidates(
      [
        candidate({ noteId: 'weak', score: 1 }),
        candidate({ noteId: 'strong', score: 9 }),
      ],
      'anchor',
    );
    expect(fused[0]!.noteId).toBe('strong');
  });

  it('lets a wiki link break a tie between equal text scores', () => {
    const fused = fuseCandidates(
      [
        candidate({ noteId: 'plain', score: 5 }),
        candidate({ noteId: 'linked', score: 5, linked: true }),
      ],
      'anchor',
    );
    expect(fused[0]!.noteId).toBe('linked');
    expect(fused[0]!.normalizedTextScore).toBe(1);
    expect(fused[0]!.recencyScore).toBeGreaterThan(0);
  });

  it('does not let recency overturn a clearly better text match', () => {
    const fused = fuseCandidates(
      [
        candidate({ noteId: 'fresh', score: 0, updatedAt: '2026-08-01T00:00:00.000Z' }),
        candidate({
          noteId: 'relevant',
          score: 100,
          updatedAt: '2020-01-01T00:00:00.000Z',
        }),
      ],
      'anchor',
      new Date('2026-08-02T00:00:00.000Z'),
    );
    expect(fused[0]!.noteId).toBe('relevant');
  });
});

describe('fuseCandidates with meaning matches', () => {
  it('ranks the best meaning match with a middling text hit, never above the best', () => {
    const fused = fuseCandidates(
      [
        candidate({ noteId: 'best-text', score: 10 }),
        candidate({ noteId: 'weak-text', score: 2 }),
        candidate({ noteId: 'worst-text', score: 1 }),
        candidate({ noteId: 'meaning', meaning: 1 }),
      ],
      'anchor',
    );
    expect(fused.map((entry) => entry.noteId)).toEqual([
      'best-text',
      'meaning',
      'weak-text',
      'worst-text',
    ]);
  });

  it('packs a meaning-only note as a meaning source, and a linked one as a link', () => {
    const packed = packSources(
      anchor,
      [
        { candidate: candidate({ noteId: 'm', meaning: 1 }), doc: paragraphs('m') },
        {
          candidate: candidate({ noteId: 'l', meaning: 1, linked: true }),
          doc: paragraphs('l'),
        },
      ],
      [],
      10_000,
    );
    expect(packed.sources.map((source) => source.reason)).toEqual([
      'anchor',
      'meaning',
      'link',
    ]);
    expect(packed.sources[1]!.trace.meaningScore).toBe(1);
  });
});

describe('fuseCandidates, meaning and text together', () => {
  it('ranks a note found both ways above the same note found by meaning alone', () => {
    const fused = fuseCandidates(
      [
        candidate({ noteId: 'top', score: 10 }),
        candidate({ noteId: 'both', score: 1, meaning: 1 }),
        candidate({ noteId: 'meaning-only', meaning: 0.9 }),
      ],
      'anchor',
    );
    expect(fused.map((entry) => entry.noteId)).toEqual(['top', 'both', 'meaning-only']);
  });

  it('does not rescale text hits when a meaning match arrives', () => {
    const texts = [
      candidate({ noteId: 'a', score: 10 }),
      candidate({ noteId: 'b', score: 4 }),
      candidate({ noteId: 'c', score: 2 }),
    ];
    const before = fuseCandidates(texts, 'anchor');
    const after = fuseCandidates(
      [...texts, candidate({ noteId: 'm', meaning: 1 })],
      'anchor',
    );
    for (const id of ['a', 'b', 'c']) {
      expect(after.find((entry) => entry.noteId === id)!.normalizedTextScore).toBe(
        before.find((entry) => entry.noteId === id)!.normalizedTextScore,
      );
    }
  });
});

describe('packSources', () => {
  it('always puts the anchor first and whole', () => {
    const { sources } = packSources(
      anchor,
      [
        {
          candidate: candidate({ noteId: 'other', score: 100 }),
          doc: paragraphs('something else'),
        },
      ],
      ['something'],
      10_000,
    );
    expect(sources[0]!.noteId).toBe('anchor');
    expect(sources[0]!.reason).toBe('anchor');
    expect(sources[0]!.truncated).toBe(false);
  });

  it('stops at MAX_SOURCES and counts the rest as dropped', () => {
    const ranked = Array.from({ length: MAX_SOURCES + 5 }, (_, index) => ({
      candidate: candidate({ noteId: `n${index}`, score: 10 - index }),
      doc: paragraphs('court'),
    }));
    const { sources, droppedCount } = packSources(anchor, ranked, [], 1_000_000);
    // The anchor holds one of the slots, so one fewer candidate fits than the
    // cap suggests.
    expect(sources).toHaveLength(MAX_SOURCES);
    expect(droppedCount).toBe(ranked.length - (MAX_SOURCES - 1));
  });

  it('stops when the budget runs out', () => {
    const long = paragraphs('x'.repeat(20_000));
    const ranked = [
      { candidate: candidate({ noteId: 'a' }), doc: long },
      { candidate: candidate({ noteId: 'b' }), doc: long },
      { candidate: candidate({ noteId: 'c' }), doc: long },
    ];
    const { sources, droppedCount } = packSources(anchor, ranked, [], 8_000);
    expect(sources.length).toBeLessThan(4);
    expect(droppedCount).toBeGreaterThan(0);
  });

  it('marks a note it had to window, and keeps the matching heading section', () => {
    const doc = sectioned(
      ['Introduction', 'x'.repeat(12_000)],
      ['Eigenvectors', 'the eigenvector does not rotate'],
      ['Appendix', 'y'.repeat(12_000)],
    );
    const { sources } = packSources(
      anchor,
      [{ candidate: candidate({ noteId: 'long' }), doc }],
      ['eigenvector'],
      2_000,
    );
    const windowed = sources.find((source) => source.noteId === 'long');
    expect(windowed?.truncated).toBe(true);
    expect(JSON.stringify(windowed?.doc)).toContain('eigenvector');
    expect(windowed?.trace.section?.heading).toBe('Eigenvectors');
    expect(windowed?.trace.matchedKeywords).toEqual(['eigenvector']);
  });

  it('reports a link-sourced note as such', () => {
    const { sources } = packSources(
      anchor,
      [
        {
          candidate: candidate({ noteId: 'linked', linked: true }),
          doc: paragraphs('related'),
        },
      ],
      [],
      10_000,
    );
    expect(sources[1]!.reason).toBe('link');
  });
});

describe('headingSectionWindow', () => {
  it('centres on the best-matching heading section rather than the start', () => {
    const doc = sectioned(
      ['Introduction', 'filler'],
      ['Eigenvectors', 'the eigenvector paragraph'],
      ['Appendix', 'tail'],
    );
    const budget = estimateTokens(
      '## Eigenvectors\n\nthe eigenvector paragraph' + ' '.repeat(2 * MARKER_CHARS),
    );
    const window = headingSectionWindow(doc, ['eigenvector'], budget);
    expect(JSON.stringify(window?.doc)).toContain('eigenvector');
    expect(JSON.stringify(window?.doc)).not.toContain('Introduction');
    expect(window?.heading).toBe('Eigenvectors');
    expect(window?.startBlock).toBe(2);
    expect(window?.endBlock).toBe(3);
  });

  it('centres on the block a meaning match names, over the keywords', () => {
    const doc = sectioned(
      ['Valeurs propres', 'valeur '.repeat(60)],
      ['Transcription', 'le professeur insiste sur la direction '.repeat(10)],
    );
    // Block 2 (zero-based) is the second heading; the keyword is in the first.
    const window = headingSectionWindow(doc, ['valeur'], 200, undefined, 3);
    expect(window?.heading).toBe('Transcription');
    expect(headingSectionWindow(doc, ['valeur'], 200)?.heading).toBe('Valeurs propres');
  });

  it('takes the moment around a matched passage in a transcript too long to send whole', () => {
    // The shape `transcriptBlocks` writes: one anchored paragraph per stretch
    // of the lecture, no headings, after a provenance line.
    const words = (text: string, start: number): TranscriptWord[] =>
      text.split(' ').map((word, index) => ({
        text: word,
        start: start + index * 0.3,
        end: start + index * 0.3 + 0.3,
        confidence: 0.95,
      }));
    const paragraphs = Array.from({ length: 30 }, (_, index) => ({
      startMs: index * 40_000,
      endMs: index * 40_000 + 30_000,
      words: words(
        index === 20
          ? 'the demand curve barely moves when the price rises for insulin'
          : `filler sentence number ${index} about nothing in particular at all today`,
        index * 40,
      ),
    }));
    const doc: NoteDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Transcript of lecture 3' }],
        },
        ...transcriptBlocks(paragraphs, 'rec-1').blocks,
      ],
    };
    // Paragraph 20 is block 21; `semanticBlock` would carry 22, one-based.
    const window = headingSectionWindow(doc, [], 80, undefined, 21);
    expect(window).not.toBeNull();
    expect(window!.startBlock).toBeLessThanOrEqual(21);
    expect(window!.endBlock).toBeGreaterThanOrEqual(21);
    expect(window!.endBlock - window!.startBlock).toBeLessThan(doc.content.length - 1);
    expect(docToMarkdown(window!.doc)).toContain('insulin');
    // Without a named passage an unheaded note is still never sliced.
    expect(headingSectionWindow(doc, ['insulin'], 80)).toBeNull();
  });

  it('grows outwards by complete sections when the budget allows', () => {
    const doc = sectioned(
      ['Introduction', 'intro'],
      ['Eigenvectors', 'the eigenvector paragraph'],
      ['Appendix', 'tail'],
    );
    const window = headingSectionWindow(doc, ['eigenvector'], 10_000);
    expect(window?.doc.content).toHaveLength(6);
  });

  it('does not split an oversized unheaded note into arbitrary blocks', () => {
    expect(headingSectionWindow(paragraphs('x'.repeat(10_000)), [], 10)).toBeNull();
  });

  it('keeps a preamble as its own section', () => {
    const doc: NoteDoc = {
      type: 'doc',
      content: [
        ...paragraphs('short preamble').content,
        ...sectioned(['Details', 'longer material']).content,
      ],
    };
    const window = headingSectionWindow(
      doc,
      ['preamble'],
      estimateTokens('short preamble' + ' '.repeat(MARKER_CHARS)),
    );
    expect(window?.heading).toBeNull();
    expect(window?.startBlock).toBe(0);
    expect(window?.endBlock).toBe(0);
  });
});

describe('sourceBudget', () => {
  it('reserves the larger answer allowance without starving small local contexts', () => {
    expect(sourceBudget('', { contextTokens: 32_768 })).toBe(23_076);
    expect(sourceBudget('', { contextTokens: 8_192 })).toBe(4_644);
  });
  it('shrinks as the conversation grows', () => {
    const long = 'word '.repeat(100_000);
    expect(sourceBudget(long)).toBeLessThan(sourceBudget('short question'));
  });

  it('keeps the whole request under the refusal ceiling', () => {
    const spoken = 'word '.repeat(60_000);
    expect(sourceBudget(spoken) + estimateTokens(spoken)).toBeLessThan(MAX_INPUT_TOKENS);
  });
});
