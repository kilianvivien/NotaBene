import type { Page } from '@playwright/test';

/**
 * The student's own agent without one: the adapter's object is patched in the
 * page, so no switch for it exists in the app. Each message gets a turn that
 * reads a note, says something and asks for one change.
 */
export async function fakeOwnAgent(page: Page) {
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { acp } = await load('/src/lib/adapters/index.ts');
    const { platformRuntime } = await load('/src/lib/platform/runtime.ts');
    Object.assign(platformRuntime.capabilities, { mcpServer: true });
    const { useLibraryStore } = await load('/src/lib/state/libraryStore.ts');
    const [{ id, title }] = useLibraryStore.getState().notes;
    const note = { id, title } as { id: string; title: string };
    const log = { opened: 0, closed: 0, sent: [] as unknown[] };
    (window as unknown as { __acp: typeof log }).__acp = log;

    let hear: (chat: unknown) => void = () => undefined;
    let chat: Record<string, unknown> | null = null;
    let kept: Record<string, unknown> | null = null;
    let lines: { id: number; runId: string; body: Record<string, unknown> }[] = [];
    let turns = 0;
    const tell = (changed: Record<string, unknown>, from = 0) => {
      chat = { ...chat, ...changed, version: (chat!.version as number) + 1, lines };
      hear(structuredClone({ ...chat, lines: lines.slice(from) }));
    };
    const option = (kind: string, current: string, all: [string, string][]) => ({
      kind,
      current,
      choices: all.map(([value, name]) => ({ value, name, description: null })),
    });
    Object.assign(acp, {
      engines: async () =>
        [
          ['vibe', 'Mistral Vibe', 'Mistral AI', false],
          ['codex', 'Codex', 'OpenAI', true],
          ['antigravity', 'Antigravity', 'Google', false],
        ].map(([id, name, maker, readsWithoutAsking]) => ({
          id,
          name,
          maker,
          presence: 'installed',
          program: `/opt/${id as string}`,
          install: `install ${id as string}`,
          docs: 'https://example.test',
          readsWithoutAsking,
          tried: id !== 'antigravity',
        })),
      chat: async () => structuredClone(chat),
      onChat: async (handler: typeof hear) => {
        hear = handler;
        return () => undefined;
      },
      openChat: async ({ engine }: { engine: string }) => {
        log.opened += 1;
        lines = [];
        chat = {
          id: `chat-${log.opened}`,
          engine,
          name: engine === 'codex' ? 'Codex' : 'Mistral Vibe',
          version: 1,
          state: 'ready',
          error: null,
          unsaved: false,
          signIn: [],
          options: [
            option('model', 'medium', [
              ['medium', 'Mistral Medium 3.5'],
              ['large', 'Mistral Large 4'],
            ]),
            option('effort', 'high', [
              ['off', 'Off'],
              ['high', 'High'],
            ]),
          ],
          waiting: [],
          lines,
        };
        return structuredClone(chat);
      },
      send: async (_id: string, text: string, about: { shown: string | null }) => {
        log.sent.push({ text, about });
        const runId = `turn-${++turns}`;
        const say = (body: Record<string, unknown>) =>
          lines.push({ id: lines.length + 1, runId, body });
        say({ kind: 'student', text: about.shown ?? text });
        say({ kind: 'read', tool: 'list_notes', note: null });
        say({ kind: 'read', tool: 'read_note', note });
        say({ kind: 'agent', text: 'The title is vague. I would **name the subject**.' });
        say({
          kind: 'change',
          answer: 'open',
          error: null,
          card: {
            id: `card-${turns}`,
            tool: 'update_note',
            always: false,
            change: {
              notes: [note],
              task: null,
              courses: [],
              hunks: [
                {
                  at: 0,
                  before: ['Prices move when demand moves.'],
                  after: ['Prices move when **demand** moves, and supply answers later.'],
                },
              ],
              arguments: { noteId: note.id, title: 'Supply and demand', markdown: 'x' },
            },
          },
        });
        tell({ state: 'working' });
      },
      answer: async (_id: string, card: string, decision: string) => {
        for (const { body } of lines) {
          if ((body.card as { id?: string } | undefined)?.id === card)
            body.answer = decision === 'no' ? 'refused' : 'done';
        }
        tell({ state: 'ready' });
        return true;
      },
      choose: async (_id: string, pick: { kind: string; value: string }) =>
        tell({
          options: (chat!.options as { kind: string }[]).map((entry) =>
            entry.kind === pick.kind ? { ...entry, current: pick.value } : entry,
          ),
        }),
      stop: async () => {
        tell({ state: 'ready' });
        return [];
      },
      closeChat: async () => {
        log.closed += 1;
        if (chat && lines.length) kept = { ...chat, state: 'saved', lines };
        chat = null;
      },
      chats: async () =>
        kept
          ? [
              {
                id: kept.id,
                engine: kept.engine,
                title: 'Make the title clearer',
                updatedAt: new Date().toISOString(),
              },
            ]
          : [],
      readChat: async () => structuredClone({ ...kept, version: 0 }),
      chatStorage: async () => ({ count: kept ? 1 : 0, bytes: kept ? 48_000 : 0 }),
      clearChats: async () => {
        kept = chat = null;
      },
    });
  });
}
