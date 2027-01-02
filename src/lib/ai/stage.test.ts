import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { aiTransport } from '@/lib/adapters';
import { providerById } from './providers';
import { watchStage, type AiStage } from './stage';
import { runStructured } from './structured';

afterEach(() => vi.restoreAllMocks());

it('says when a model is waited for, tried again and asked to repair its answer', async () => {
  const answer = (content: string, status = 200) => ({
    status,
    headers: {},
    body: JSON.stringify({ choices: [{ message: { content } }] }),
  });
  vi.spyOn(aiTransport, 'request')
    .mockResolvedValueOnce(answer('', 503))
    .mockResolvedValueOnce(answer('not what was asked'))
    .mockResolvedValueOnce(answer('{"title":"Yes"}'));
  const controller = new AbortController();
  const stages: AiStage[] = [];
  watchStage(controller.signal, (stage) => stages.push(stage));

  await runStructured(
    {
      provider: {
        definition: providerById('ollama')!,
        baseUrl: 'http://localhost:11434/v1',
        apiKey: null,
        model: 'm',
      },
      messages: [{ role: 'user', content: 'x' }],
      maxTokens: 100,
      temperature: 0,
    },
    z.object({ title: z.string() }),
    { signal: controller.signal },
  );
  expect(stages).toEqual(['waiting', 'retrying', 'repairing']);
});
