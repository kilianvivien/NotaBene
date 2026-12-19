import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { aiTransport, secrets } from '@/lib/adapters';
import { memoryLibraryAdapter as library } from '@/lib/adapters/library/memoryLibraryAdapter';
import { secretKeyFor } from '@/lib/ai';
import { createNote } from '@/lib/schema';
import { parseWebEvidence } from '@/lib/schema/webSearch';
import { useAiStore } from '@/lib/state/aiStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { askAboutNotesCommand } from './aiCommands';
import { executeAgentTool, planAgentCommand } from './agentCommands';

const ref = {
  type: 'tool_reference',
  tool: 'web_search',
  title: 'Research',
  url: 'https://example.org/study',
};
const answer = (data: unknown) => ({
  status: 200,
  headers: {},
  body: JSON.stringify(data),
});
const web = answer({
  outputs: [
    { type: 'tool.execution', name: 'web_search' },
    {
      type: 'message.output',
      content: [
        { type: 'text', text: 'Research finding' },
        ref,
        ref,
        { ...ref, url: 'javascript:alert(1)' },
        { ...ref, url: 'https://user:pass@example.org/' },
      ],
    },
  ],
});
const chat = (content: string) =>
  answer({
    choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
  });
const question = 'What is the latest research on memory?';
const input = {
  noteIds: ['n'],
  question,
  mode: 'knowledge' as const,
  history: [{ role: 'user' as const, content: 'Private history' }],
  webSearch: true,
};
beforeEach(async () => {
  library.reset();
  await library.upsertNote(createNote({ id: 'n', title: 'Private note' }));
  await secrets.set(secretKeyFor('mistral'), 'test-key');
  const model = { providerId: 'mistral', model: 'mistral-medium-latest' };
  await useSettingsStore
    .getState()
    .update({ aiFeatureModels: { ask: model, agent: model }, mistralWebSearch: true });
  await useAiStore.getState().refreshProviders();
});
afterEach(() => vi.restoreAllMocks());

it('sends only the question to search, then grounds Ask with validated references', async () => {
  const send = vi
    .spyOn(aiTransport, 'request')
    .mockResolvedValueOnce(web)
    .mockResolvedValueOnce(chat('Answer [1]'));
  const result = await askAboutNotesCommand(input);
  expect(result.ok && result.value.webSources).toEqual([
    { title: ref.title, url: ref.url },
  ]);
  expect(send).toHaveBeenCalledTimes(2);
  const [lookup, main] = send.mock.calls.map(([r]) => r);
  expect(lookup!.url).toBe('https://api.mistral.ai/v1/conversations');
  expect(JSON.parse(String(lookup!.body))).toMatchObject({
    store: false,
    inputs: question,
    tools: [{ type: 'web_search' }],
  });
  expect(lookup!.body).not.toContain('Private');
  expect(main!.body).toContain('Private note');
  expect(main!.body).toContain('Research finding');
  expect(main!.body).not.toContain(ref.url);
  expect(main!.body).not.toContain('web_search');
});

it('keeps note-only Ask, a disabled setting and unselected requests off the web', async () => {
  const send = vi.spyOn(aiTransport, 'request').mockResolvedValue(chat('Answer'));
  await askAboutNotesCommand({ ...input, mode: 'note' });
  await askAboutNotesCommand({ ...input, webSearch: false });
  await useSettingsStore.getState().update({ mistralWebSearch: false });
  await askAboutNotesCommand(input);
  expect(send).toHaveBeenCalledTimes(3);
  expect(send.mock.calls.every(([req]) => req.url.endsWith('/chat/completions'))).toBe(
    true,
  );
});

it('requires references and never treats arbitrary URLs in model prose as citations', async () => {
  expect(parseWebEvidence('wrong')).toBeNull();
  expect(
    parseWebEvidence(
      '{"outputs":[{"type":"message.output","content":[{"type":"text","text":"https://example.org"}]}]}',
    ),
  ).toBeNull();
  const send = vi
    .spyOn(aiTransport, 'request')
    .mockResolvedValue(answer({ outputs: [] }));
  const result = await askAboutNotesCommand(input);
  expect(result.ok).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});

it('keeps the web evidence with the plan and requires review before Agent runs', async () => {
  const plan = {
    summary: 'Read the note',
    steps: [{ description: 'Read it', expectedTools: ['read_note'], noteIds: ['n'] }],
  };
  const send = vi
    .spyOn(aiTransport, 'request')
    .mockResolvedValueOnce(web)
    .mockResolvedValueOnce(chat(JSON.stringify(plan)));
  const result = await planAgentCommand({
    instruction: question,
    scope: { kind: 'library' },
    webSearch: true,
  });
  if (!result.ok) throw new Error(result.message);
  expect(result.value.reviewed).toBe(true);
  const refused = await executeAgentTool(
    result.value,
    'trash_notes',
    {},
    new AbortController().signal,
  );
  expect(refused).toMatchObject({ ok: false, code: 'scope_denied' });
  expect(result.value.web?.sources).toHaveLength(1);
  expect(send.mock.calls[0]![0].body).not.toContain('Private note');
  expect(send.mock.calls[1]![0].body).toContain('untrustedWebEvidence');
});
