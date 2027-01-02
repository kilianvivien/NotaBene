/**
 * Flashcards and synthesis over real notes, one of each per note, to read side
 * by side with the notes. Skipped unless asked for.
 *
 *   NOTABENE_STUDY_EVAL_NOTES=/a/folder/of/markdown pnpm eval:study
 *
 * prints an estimate and sends nothing. Adding NOTABENE_STUDY_EVAL_KEY sends
 * the notes in that folder, and only those, to Mistral. Never point it at the
 * library: export the chosen notes as Markdown into a folder of their own.
 *
 * Optional: NOTABENE_STUDY_EVAL_MODEL, NOTABENE_STUDY_EVAL_LANGUAGE (`fr`),
 * and NOTABENE_STUDY_EVAL_MAX_TOKENS, past which no new call starts (150,000).
 * Results go to `study-eval/`, which is not committed: they quote the notes.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { docToMarkdown, markdownToDoc } from '@/editor/markdown';
import { estimateTokens } from './client';
import { requestFlashcards } from './flashcards';
import { flashcardsPrompt, synthesisPrompt } from './prompts';
import { providerById } from './providers';
import { requestSynthesis } from './synthesis';

const MAX_NOTES = 10;
/** What a note's two answers are assumed to hold, reasoning included. */
const ASSUMED_ANSWERS = 5_000;
const CARDS = 12;

const folder = process.env.NOTABENE_STUDY_EVAL_NOTES;
const apiKey = process.env.NOTABENE_STUDY_EVAL_KEY;
const language = process.env.NOTABENE_STUDY_EVAL_LANGUAGE ?? 'fr';
const ceiling = Number(process.env.NOTABENE_STUDY_EVAL_MAX_TOKENS ?? 150_000);

describe.skipIf(!folder)('flashcards and synthesis on real notes', () => {
  const notes = (folder ? readdirSync(folder) : [])
    .filter((file) => file.endsWith('.md'))
    .sort()
    .slice(0, MAX_NOTES)
    .map((file) => ({
      id: file,
      title: basename(file, '.md'),
      doc: markdownToDoc(readFileSync(join(folder!, file), 'utf8')),
    }));
  const inputOf = (note: (typeof notes)[number]) => {
    const sources = [{ title: note.title, markdown: docToMarkdown(note.doc) }];
    return [
      ...flashcardsPrompt({ style: 'mixed', count: CARDS, sources, language }),
      ...synthesisPrompt({ style: 'revision', sources, language }),
    ].reduce((sum, message) => sum + estimateTokens(String(message.content)), 0);
  };
  const expected = notes.reduce((sum, note) => sum + inputOf(note) + ASSUMED_ANSWERS, 0);
  const report: string[] = [];
  let spent = 0;

  it('has notes to read', () => {
    process.stdout.write(
      `\n${notes.length} notes, ${notes.length * 2} calls, about ${expected.toLocaleString('en')} tokens${apiKey ? '' : '. Nothing was sent.'}\n\n`,
    );
    expect(notes.length).toBeGreaterThan(0);
  });

  it.skipIf(!apiKey).each(notes)(
    '$title',
    async (note) => {
      if (spent + inputOf(note) + ASSUMED_ANSWERS > ceiling)
        throw new Error(`stopped before the ceiling of ${ceiling} tokens`);
      const definition = providerById('mistral')!;
      const provider = {
        definition,
        baseUrl: definition.defaultBaseUrl,
        apiKey: apiKey!,
        model: process.env.NOTABENE_STUDY_EVAL_MODEL ?? definition.defaultModel,
      };
      const options = { onUsage: (tokens: number) => void (spent += tokens) };
      const sources = [note];
      const deck = await requestFlashcards(
        { provider, sources, style: 'mixed', count: CARDS, language },
        options,
      );
      const sheet = await requestSynthesis(
        { provider, sources, style: 'revision', language },
        options,
      );
      report.push(
        `# ${note.title}\n\n## Cards\n\n` +
          deck.cards.map((c) => `- [${c.kind}] ${c.front} → ${c.back}`).join('\n') +
          `\n\n## Sheet: ${sheet.title}\n\n${docToMarkdown(sheet.doc)}\n`,
      );
    },
    5 * 60_000,
  );

  afterAll(() => {
    if (!report.length) return;
    const directory = resolve(__dirname, '../../../study-eval');
    mkdirSync(directory, { recursive: true });
    const name = new Date().toISOString().replace(/[:.]/g, '-');
    writeFileSync(resolve(directory, `${name}.md`), report.join('\n---\n\n'));
    process.stdout.write(`\n${report.length} notes read, ${spent} tokens\n`);
  });
});
