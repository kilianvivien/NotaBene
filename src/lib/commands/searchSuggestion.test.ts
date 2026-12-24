import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryLibraryAdapter as library } from '@/lib/adapters/library/memoryLibraryAdapter';
import type { LibraryAdapter } from '@/lib/adapters/library/LibraryAdapter';
import { createNote } from '@/lib/schema';
import { suggestSearchCommand } from './noteCommands';

/** The memory adapter has no word index; these tests lend it one. */
const speller = library as typeof library & Pick<LibraryAdapter, 'suggestWords'>;

beforeEach(async () => {
  const text = 'An eigenvector keeps its direction.';
  await library.upsertNote({
    ...createNote(),
    id: 'n1',
    title: 'Lecture 4',
    doc: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    },
    plainText: text,
  });
});

afterEach(async () => {
  delete speller.suggestWords;
  await library.purgeNote('n1');
});

describe('suggestSearchCommand', () => {
  it('offers the search respelled with the library’s own word', async () => {
    const suggest = vi.fn(async (words: string[]) =>
      words.map((word) => (word === 'eigenvetcor' ? 'eigenvector' : null)),
    );
    speller.suggestWords = suggest;
    expect(await suggestSearchCommand('eigenvetcor direction')).toBe(
      'eigenvector direction',
    );
    expect(suggest).toHaveBeenCalledWith(['eigenvetcor', 'direction']);
    // An exact phrase is never second-guessed.
    expect(await suggestSearchCommand('"eigenvetcor"')).toBeNull();
  });

  it('offers nothing that would find nothing either', async () => {
    speller.suggestWords = async (words) =>
      words.map((word) => (word === 'eigenvetcor' ? 'eigenvector' : null));
    expect(await suggestSearchCommand('eigenvetcor photosynthesis')).toBeNull();
    expect(await suggestSearchCommand('eigenvetcor', 'another-course')).toBeNull();
  });

  it('stays quiet without an index, or when it fails', async () => {
    expect(await suggestSearchCommand('eigenvetcor')).toBeNull();
    speller.suggestWords = async () => {
      throw new Error('locked');
    };
    expect(await suggestSearchCommand('eigenvetcor')).toBeNull();
  });
});
