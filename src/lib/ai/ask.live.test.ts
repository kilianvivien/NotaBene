/**
 * Does a real model refer to the right passages, and is the prompt reused?
 *
 *   NOTABENE_ASK_LIVE=1 MISTRAL_API_KEY=… npx vitest run src/lib/ai/ask.live.test.ts
 *
 * Made-up notes of the development half only. It costs the owner money: ask
 * first. Six calls of about 3,000 tokens in, 300 out.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { fetchAiTransport } from '@/lib/adapters/ai/fetchAiTransport';
import { corpus, evalNote } from '@/lib/eval/corpus';
import { requestAnswer, type AskTurn } from './ask';
import type { AiUsage, ResolvedProvider } from './protocols';
import { providerById } from './providers';

vi.mock('@/lib/adapters', async (original) => ({
  ...(await original<typeof import('@/lib/adapters')>()),
  aiTransport: (await import('@/lib/adapters/ai/fetchAiTransport')).fetchAiTransport,
}));

const live = process.env.NOTABENE_ASK_LIVE ? it : it.skip;
const definition = providerById('mistral')!;
const provider: ResolvedProvider = {
  definition,
  baseUrl: definition.defaultBaseUrl,
  apiKey: process.env.MISTRAL_API_KEY ?? null,
  model: process.env.NOTABENE_ASK_MODEL ?? definition.defaultModel,
};
const total = { answers: 0, cited: 0, right: 0, raw: 0, kept: 0, input: 0, cached: 0 };

beforeAll(() => expect(fetchAiTransport).toBeDefined());
afterAll(() => {
  if (process.env.NOTABENE_ASK_LIVE) console.info(provider.model, total);
});

for (const lang of ['en', 'fr'])
  live(
    `${lang}: refers to the note that answers`,
    async () => {
      const mine = (entry: { half: string; lang: string }) =>
        entry.half === 'development' && entry.lang === lang;
      const sources = corpus.notes
        .filter(mine)
        .slice(0, 12)
        .map((note) => ({ ...evalNote(note), noteId: note.id }));
      const ids = new Set(sources.map((source) => source.noteId));
      const questions = corpus.questions
        .filter((entry) => mine(entry) && ids.has(entry.relevantNoteIds[0]!))
        .slice(0, 3);
      const history: AskTurn[] = [];
      const cacheKey = crypto.randomUUID();
      for (const { question, relevantNoteIds } of questions) {
        let raw = '';
        let usage: AiUsage | undefined;
        const reply = await requestAnswer(
          {
            ...{ provider, mode: 'note', scope: 'library', language: lang, question },
            ...{ sources, history: [...history], citations: true, cacheKey },
          },
          {
            onToken: (token) => (raw += token),
            onProviderUsage: (spent) => (usage = spent),
          },
        );
        history.push(
          { role: 'user', content: question },
          { role: 'assistant', content: reply.answer },
        );
        // A student reads before asking again, and a cache takes a moment.
        await new Promise((resolve) => setTimeout(resolve, 6_000));
        total.answers += 1;
        total.cited += Number(reply.citations.length > 0);
        total.right += Number(
          reply.citations.some(({ noteId }) => relevantNoteIds.includes(noteId)),
        );
        total.raw += raw.match(/\[\^/g)?.length ?? 0;
        total.kept += reply.cited.match(/\[\^/g)?.length ?? 0;
        total.input += usage?.inputTokens ?? 0;
        total.cached += usage?.cachedTokens ?? 0;
        console.info(`Q ${question}\n${reply.cited}\n`, usage);
      }
    },
    120_000,
  );
