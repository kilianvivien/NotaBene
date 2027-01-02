/**
 * Retrieval end to end, against the in-memory library.
 *
 * The assertion that matters most is the first one: scope `note` must behave
 * exactly as the Ask panel did before retrieval existed — one source, no search.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryLibraryAdapter as library } from '@/lib/adapters/library/memoryLibraryAdapter';
import { createCourse, createNote, type Note } from '@/lib/schema';
import type { LibraryAdapter } from '@/lib/adapters/library/LibraryAdapter';
import { gatherAskSourcesCommand } from './retrievalCommands';

/** The memory adapter has no meaning reader; these tests lend it one. */
const meaningReader = library as typeof library & Pick<LibraryAdapter, 'semanticNotes'>;

function seed(
  id: string,
  title: string,
  body: string,
  overrides: Partial<Note> = {},
): Note {
  return {
    ...createNote(),
    id,
    title,
    doc: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }],
    },
    plainText: body,
    ...overrides,
  };
}

describe('gatherAskSourcesCommand', () => {
  beforeEach(async () => {
    for (const note of await library.queryNotes({ scope: 'all' })) {
      await library.purgeNote(note.id);
    }
    await library.upsertCourse(createCourse({ id: 'algebra', name: 'Algèbre' }));
  });

  it('does not search at all when the scope is the open note', async () => {
    await library.upsertNote(
      seed('anchor', 'Cours 4', 'un vecteur propre ne tourne pas'),
    );
    await library.upsertNote(seed('other', 'Cours 5', 'un vecteur propre encore'));
    const spy = vi.spyOn(library, 'searchNotes');

    const result = await gatherAskSourcesCommand({
      anchorNoteId: 'anchor',
      scope: 'note',
      question: 'vecteur propre',
    });

    expect(result.ok && result.value.sources).toHaveLength(1);
    expect(result.ok && result.value.sources[0]!.noteId).toBe('anchor');
    expect(result.ok && result.value.trace).toMatchObject({
      scope: 'note',
      candidatesConsidered: 0,
      sourcesSelected: 1,
    });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('finds a note the question shares no exact phrase with', async () => {
    await library.upsertNote(seed('anchor', 'Sommaire', 'plan du cours'));
    await library.upsertNote(
      seed('lecture', 'Vecteurs propres', 'un vecteur propre ne tourne pas'),
    );
    await library.upsertNote(seed('noise', 'Chimie', 'titrage et pH'));

    const result = await gatherAskSourcesCommand({
      anchorNoteId: 'anchor',
      scope: 'library',
      question: 'quel vecteur garde sa direction ?',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.sources[0]!.noteId).toBe('anchor');
    expect(result.value.sources.map((source) => source.noteId)).toContain('lecture');
    expect(result.value.sources.map((source) => source.noteId)).not.toContain('noise');
    const trace = result.value.sources.find(
      (source) => source.noteId === 'lecture',
    )?.trace;
    expect(trace?.matchedKeywords).toContain('vecteur');
    expect(trace?.rawTextScore).toBeGreaterThan(0);
    expect(trace?.fusedScore).toBeGreaterThan(0);
    expect(result.value.trace).toMatchObject({
      scope: 'library',
      keywords: ['vecteur', 'garde', 'direction'],
      sourcesSelected: result.value.sources.length,
    });
  });

  it('stays inside the course when asked to', async () => {
    await library.upsertNote(seed('anchor', 'Sommaire', 'plan', { courseId: 'algebra' }));
    await library.upsertNote(
      seed('inside', 'Vecteurs', 'vecteur propre', { courseId: 'algebra' }),
    );
    await library.upsertNote(seed('outside', 'Ailleurs', 'vecteur propre'));

    const result = await gatherAskSourcesCommand({
      anchorNoteId: 'anchor',
      scope: 'course',
      question: 'vecteur propre',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ids = result.value.sources.map((source) => source.noteId);
    expect(ids).toContain('inside');
    expect(ids).not.toContain('outside');
  });

  it('pulls in a wiki-linked note even when the words do not match', async () => {
    await library.upsertNote(seed('related', 'Annexe', 'contenu sans rapport lexical'));
    const anchor = seed('anchor', 'Cours', 'voir aussi');
    anchor.doc.content.push({
      type: 'paragraph',
      content: [{ type: 'wikiLink', attrs: { noteId: 'related', title: 'Annexe' } }],
    });
    await library.upsertNote(anchor);

    const result = await gatherAskSourcesCommand({
      anchorNoteId: 'anchor',
      scope: 'library',
      question: 'explique le théorème spectral',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const related = result.value.sources.find((source) => source.noteId === 'related');
    expect(related?.reason).toBe('link');
  });

  it('never returns an archived or trashed note', async () => {
    await library.upsertNote(seed('anchor', 'Cours', 'plan'));
    await library.upsertNote(
      seed('archived', 'Vieux', 'vecteur propre', { archived: true }),
    );
    await library.upsertNote(seed('live', 'Actuel', 'vecteur propre'));

    const result = await gatherAskSourcesCommand({
      anchorNoteId: 'anchor',
      scope: 'library',
      question: 'vecteur propre',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ids = result.value.sources.map((source) => source.noteId);
    expect(ids).toContain('live');
    expect(ids).not.toContain('archived');
  });

  it('falls back to recent notes when the question has no content words', async () => {
    await library.upsertNote(seed('anchor', 'Cours', 'plan'));
    await library.upsertNote(
      seed('recent', 'Hier', 'du contenu', {
        updatedAt: '2026-08-01T00:00:00.000Z',
      }),
    );

    const result = await gatherAskSourcesCommand({
      anchorNoteId: 'anchor',
      scope: 'library',
      question: 'why is that so?',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.keywords).toEqual([]);
    const recent = result.value.sources.find((source) => source.noteId === 'recent');
    expect(recent?.reason).toBe('recent');
  });

  it('at linked scope, gathers the neighbourhood and never searches', async () => {
    const link = (noteId: string, title: string) => ({
      type: 'wikiLink',
      attrs: { noteId, title },
    });
    await library.upsertNote(seed('out', 'Amortissement', 'le frottement dissipe'));
    await library.upsertNote({
      ...seed('anchor', 'Cours 4', 'voir'),
      doc: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'voir ' }, link('out', 'Amortissement')],
          },
        ],
      },
    });
    await library.upsertNote({
      ...seed('in', 'Cours 5', 'suite de'),
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [link('anchor', 'Cours 4')] }],
      },
    });
    // Answers the question word for word, and is linked to nothing.
    await library.upsertNote(seed('stranger', 'Ailleurs', 'le frottement dissipe aussi'));
    const spy = vi.spyOn(library, 'searchNotes');

    const result = await gatherAskSourcesCommand({
      anchorNoteId: 'anchor',
      scope: 'linked',
      question: 'que fait le frottement ?',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.sources.map((source) => source.noteId).sort()).toEqual([
      'anchor',
      'in',
      'out',
    ]);
    expect(result.value.sources[0]!.noteId).toBe('anchor');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('adds a local meaning match the text search missed, in scope', async () => {
    await library.upsertNote(seed('anchor', 'Sommaire', 'plan du cours'));
    await library.upsertNote(seed('lecture', 'Vecteurs propres', 'un vecteur propre'));
    await library.upsertNote(seed('spectral', 'Théorème spectral', 'diagonalisable'));
    const spectralRow = (await library.queryNotes({ scope: 'all' })).find(
      (note) => note.id === 'spectral',
    )!;
    const semanticNotes = vi.fn<NonNullable<LibraryAdapter['semanticNotes']>>(
      async () => [{ ...spectralRow, semanticBlock: 0 }],
    );
    meaningReader.semanticNotes = semanticNotes;
    try {
      const result = await gatherAskSourcesCommand({
        anchorNoteId: 'anchor',
        scope: 'library',
        question: 'quel vecteur garde sa direction ?',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const spectral = result.value.sources.find(
        (source) => source.noteId === 'spectral',
      );
      expect(spectral?.reason).toBe('meaning');
      // The question goes whole — the reader declines an any-word query.
      expect(semanticNotes).toHaveBeenCalledWith(
        expect.objectContaining({
          text: 'quel vecteur garde sa direction ?',
          scope: 'live',
        }),
        false,
      );
      expect(semanticNotes.mock.calls[0]![0]).not.toHaveProperty('textMatch');

      await gatherAskSourcesCommand({
        anchorNoteId: 'anchor',
        scope: 'library',
        question: 'et le deuxième ?',
        priorQuestions: ['quel vecteur garde sa direction ?'],
      });
      expect(semanticNotes.mock.calls[1]![0].text).toBe(
        'quel vecteur garde sa direction ? et le deuxième ?',
      );
    } finally {
      delete meaningReader.semanticNotes;
    }
  });

  it('keeps text results when the meaning reader fails, and never asks it at linked scope', async () => {
    await library.upsertNote(seed('anchor', 'Sommaire', 'plan du cours'));
    await library.upsertNote(seed('lecture', 'Vecteurs propres', 'un vecteur propre'));
    const semanticNotes = vi.fn<NonNullable<LibraryAdapter['semanticNotes']>>(
      async () => {
        throw new Error('model unavailable');
      },
    );
    meaningReader.semanticNotes = semanticNotes;
    try {
      const wide = await gatherAskSourcesCommand({
        anchorNoteId: 'anchor',
        scope: 'library',
        question: 'quel vecteur garde sa direction ?',
      });
      expect(wide.ok && wide.value.sources.map((source) => source.noteId)).toEqual([
        'anchor',
        'lecture',
      ]);
      semanticNotes.mockClear();
      await gatherAskSourcesCommand({
        anchorNoteId: 'anchor',
        scope: 'linked',
        question: 'quel vecteur garde sa direction ?',
      });
      await gatherAskSourcesCommand({
        anchorNoteId: 'anchor',
        scope: 'note',
        question: 'quel vecteur garde sa direction ?',
      });
      expect(semanticNotes).not.toHaveBeenCalled();
    } finally {
      delete meaningReader.semanticNotes;
    }
  });

  it('reports a missing anchor rather than answering from nothing', async () => {
    const result = await gatherAskSourcesCommand({
      anchorNoteId: 'nope',
      scope: 'library',
      question: 'anything',
    });
    expect(result.ok).toBe(false);
  });
});
