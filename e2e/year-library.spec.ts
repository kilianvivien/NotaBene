import { expect, test } from '@playwright/test';
import { openApp } from './app';

test('navigates a year of notes across page boundaries with a full sidebar', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const { useLibraryStore } = await load('/src/lib/state/libraryStore.ts');
    const { createCourse, createNote, createSection, TagSchema } = await load(
      '/src/lib/schema/index.ts',
    );
    for (let i = 0; i < 8; i++) {
      const courseId = 'course-' + i;
      await library.upsertCourse(
        createCourse({ id: courseId, name: 'Seminar ' + i, order: i }),
      );
      for (let j = 0; j < 15; j++) {
        await library.upsertSection(
          createSection({
            id: 's-' + i + '-' + j,
            courseId,
            name: 'Week ' + j,
            order: j,
          }),
        );
      }
    }
    for (let i = 0; i < 200; i++)
      await library.upsertTag(TagSchema.parse({ id: 'tag-' + i, name: 'Topic ' + i }));
    await library.upsertNotes(
      Array.from({ length: 1500 }, (_, i) =>
        createNote({
          id: 'n-' + i,
          title: 'Lecture ' + i,
          courseId: 'course-' + (i % 8),
          sectionId: 's-' + (i % 8) + '-' + (i % 15),
          tagIds: ['tag-' + (i % 200)],
          updatedAt: new Date(Date.UTC(2026, 1, 1, 0, 0, -i)).toISOString(),
        }),
      ),
    );
    await useLibraryStore.getState().bootstrap();
  });
  const expand = page.getByRole('button', { name: 'Expand', exact: true });
  await expect(expand).toHaveCount(8);
  await expand.first().click();
  await expect(page.getByText('Week 14', { exact: true })).toBeVisible();
  await expect(page.getByText('Topic 199', { exact: true })).toBeAttached();
  const list = page.getByRole('listbox', { name: 'Notes' });
  const row = (i: number) => list.locator('[data-note-index="' + i + '"]');
  await list.evaluate(
    (element) => (element.parentElement!.scrollTop = element.scrollHeight),
  );
  await row(199).click();
  await row(199).press('ArrowDown');
  await expect(row(200)).toBeFocused();
  await expect(row(200)).toHaveAttribute('aria-current', 'true');
  await row(200).press('Shift+ArrowDown');
  await expect(list.getByRole('option', { selected: true })).toHaveCount(2);
  await row(201).press('Escape');
  await expect(list.getByRole('option', { selected: true })).toHaveCount(1);
  for (const end of [399, 599, 799, 999, 1199, 1399, 1499]) {
    await list.evaluate(
      (element) => (element.parentElement!.scrollTop = element.scrollHeight),
    );
    await expect(row(end)).toBeVisible();
  }
  await row(1499).click();
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
    'Lecture 1499',
  );
});

test('search timing follows the painted list without recording the query', async ({
  page,
}) => {
  await openApp(page, 'empty');
  const search = page.getByRole('combobox', { name: 'Search notes or commands' });
  await search.fill('a private query');
  await expect
    .poll(() =>
      page.evaluate(() =>
        performance
          .getEntriesByName('notabene-search-paint', 'measure')
          .map((entry) => (entry as PerformanceMeasure).detail),
      ),
    )
    .toEqual([null]);
});

test('MCP timing waits for the matching title in the list or held editor', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const { createNote } = await load('/src/lib/schema/index.ts');
    const { useLibraryStore } = await load('/src/lib/state/libraryStore.ts');
    const { startAgentBridge } = await load('/src/lib/mcp/agentBridge.ts');
    const { mcp } = await load('/src/lib/adapters/index.ts');
    let receive!: (request: unknown) => void;
    mcp.onRequest = async (handler: typeof receive) => {
      receive = handler;
      return () => {};
    };
    await startAgentBridge();
    const note = createNote({ id: 'year-1', title: 'Original' });
    await library.upsertNote(note);
    await useLibraryStore.getState().bootstrap();
    const title =
      'NB-year native 0 ' + (performance.timeOrigin + performance.now()).toFixed(3);
    const request = {
      client: { name: 'NotaBene year benchmark' },
      method: 'update_note',
      args: { noteId: note.id, title },
      nativeOutcome: { ok: true },
    };
    const { watchLibraryChanges } = await load('/src/lib/state/libraryChanges.ts');
    let change!: (kind: string) => void;
    library.watchChanges = async (handler: typeof change) => {
      change = handler;
      return () => {};
    };
    await watchLibraryChanges();
    receive({ ...request, id: 'failed', nativeOutcome: { ok: false } });
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    if (performance.getEntriesByName('notabene-mcp-write-paint').length)
      throw new Error('Measured the old title');
    await library.upsertNote({ ...note, title });
    change('notes');
    receive({ ...request, id: 'native' });
  });
  const routes = () =>
    page.evaluate(() =>
      performance
        .getEntriesByName('notabene-mcp-write-paint')
        .map((e) => (e as PerformanceMeasure).detail),
    );
  await expect.poll(routes).toEqual([{ route: 'native' }]);
  await page.locator('[data-note-id="year-1"]').click();
  await expect(page.locator('textarea[data-editor-title]')).toHaveValue(
    /^NB-year native/,
  );
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { useEditorStore } = await load('/src/lib/state/editorStore.ts');
    const { startAgentBridge } = await load('/src/lib/mcp/agentBridge.ts');
    const { mcp } = await load('/src/lib/adapters/index.ts');
    let receive!: (request: unknown) => void;
    mcp.onRequest = async (handler: typeof receive) => {
      receive = handler;
      return () => {};
    };
    await startAgentBridge();
    const title =
      'NB-year held 0 ' + (performance.timeOrigin + performance.now()).toFixed(3);
    const request = {
      client: { name: 'NotaBene year benchmark' },
      method: 'update_note',
      args: {
        noteId: 'year-1',
        title,
        baseUpdatedAt: useEditorStore.getState().note.updatedAt,
      },
    };
    receive({ ...request, id: 'wrong-route', nativeOutcome: { ok: true } });
    await new Promise<void>((resolve, reject) => {
      mcp.respond = async (
        _id: string,
        response: { ok: boolean; result?: { title: string } },
      ) => {
        if (response.ok && response.result?.title === title) resolve();
        else reject(new Error('Missing editor receipt'));
      };
      receive({ ...request, id: 'held' });
    });
  });
  await expect.poll(routes).toEqual([{ route: 'native' }, { route: 'held' }]);
});
