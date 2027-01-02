import { expect, test, type Page } from '@playwright/test';
import { openApp } from './app';

/**
 * The whole wide-scope Ask path, in a browser, against a stubbed provider.
 *
 * `pnpm dev` runs the in-memory store and the `fetch` transport, so the only
 * thing standing between this test and the real feature is the model itself —
 * which is replaced by a route handler that records what it was sent. That
 * recording is the point: asserting the *retrieved* note's text reached the
 * prompt is the only way to prove retrieval worked, rather than that the panel
 * merely rendered something.
 */

/** One OpenAI-shaped SSE stream. Ollama speaks this dialect. */
function sseBody(text: string): string {
  const frames = text
    .split(' ')
    .map(
      (word, index) =>
        `data: ${JSON.stringify({
          choices: [{ delta: { content: index ? ` ${word}` : word } }],
        })}\n\n`,
    )
    .join('');
  return `${frames}data: [DONE]\n\n`;
}

const ANSWER = 'An eigenvector keeps its direction under the transformation.';

/** Capture every prompt the panel sends, and answer with a fixed sentence. */
async function stubProvider(
  page: Page,
  answer: (prompt: string) => string = () => ANSWER,
): Promise<{ prompts: string[] }> {
  const prompts: string[] = [];
  await page.route('**/chat/completions', async (route) => {
    prompts.push(route.request().postData() ?? '');
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sseBody(answer(prompts.at(-1)!)),
    });
  });
  return { prompts };
}

/** Ollama needs no key — just the local-runtime switch. */
async function enableStubbedProvider(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'AI providers' }).click();
  await page
    .getByRole('button', { name: /Ollama/ })
    .first()
    .click();
  await page.getByRole('checkbox', { name: 'Use this local runtime' }).check();
  await page.getByRole('button', { name: 'Close' }).click();
}

async function createNote(page: Page, title: string, body: string) {
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByRole('textbox', { name: 'Note title' }).fill(title);
  await page.getByLabel('Start typing, or press / for blocks').fill(body);
  await expect(page.getByText('Saved', { exact: true })).toBeVisible({
    timeout: 5_000,
  });
}

/** The scope control is a pop-up button: open it, then pick a row. */
async function chooseScope(page: import('@playwright/test').Page, name: string) {
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('menuitemradio', { name }).click();
}

async function ask(page: Page, question: string) {
  const composer = page.getByRole('textbox', { name: 'Ask' });
  await expect(composer).toBeEnabled();
  await composer.fill(question);
  await page.getByRole('button', { name: 'Send' }).click();
}

test('answers from a note the question never names, and cites it', async ({ page }) => {
  const stub = await stubProvider(page);

  await openApp(page);
  await enableStubbedProvider(page);

  // The note that holds the answer, in the lecturer's words.
  await createNote(
    page,
    'Lecture 4 — Eigenvectors',
    'A vector that the matrix does not rotate is called an eigenvector.',
  );
  // A decoy, so a passing test cannot just be "everything was sent".
  await createNote(page, 'Chemistry — Titration', 'Titration finds an unknown pH.');
  // The note the student is looking at, which says nothing useful.
  await createNote(page, 'Course outline', 'Week by week plan.');

  await page.getByRole('button', { name: 'Show inspector' }).click();
  await page.getByRole('radio', { name: 'Ask', exact: true }).click();
  await chooseScope(page, 'All notes');

  // Phrased the way a student remembers it, sharing no distinctive word with
  // the note that answers it.
  await ask(page, 'which vector keeps pointing the same way?');

  await expect(page.getByText(ANSWER)).toBeVisible({ timeout: 10_000 });

  // The retrieved note's own text must have reached the prompt.
  expect(stub.prompts).toHaveLength(1);
  expect(stub.prompts[0]).toContain('does not rotate is called an eigenvector');
  expect(stub.prompts[0]).toContain('Course outline');
  // …and the decoy must not have.
  expect(stub.prompts[0]).not.toContain('Titration finds an unknown');

  // The wide-scope hedge travels with it, or a miss reads as an absence.
  expect(stub.prompts[0]).toContain('the search can miss a note');

  // Citations are folded under a count; the retrieved note is among them.
  const inspector = page.locator('aside');
  await inspector.getByRole('button', { name: /^\d+ sources?$/ }).click();
  await expect(inspector.getByRole('button', { name: /Lecture 4/ })).toBeVisible();
});

test('a citation opens the note it names', async ({ page }) => {
  await stubProvider(page);

  await openApp(page);
  await enableStubbedProvider(page);

  await createNote(
    page,
    'Lecture 4 — Eigenvectors',
    'A vector that the matrix does not rotate is called an eigenvector.',
  );
  await createNote(page, 'Course outline', 'Week by week plan.');

  await page.getByRole('button', { name: 'Show inspector' }).click();
  await page.getByRole('radio', { name: 'Ask', exact: true }).click();
  await chooseScope(page, 'All notes');
  await ask(page, 'which vector keeps pointing the same way?');
  await expect(page.getByText(ANSWER)).toBeVisible({ timeout: 10_000 });

  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
    'Course outline',
  );

  // Citations are folded away under a count, so the panel does not carry a
  // list of notes under every answer. Open it, then follow one.
  const inspector = page.locator('aside');
  const citations = inspector.getByRole('button', { name: /^\d+ sources?$/ });
  await expect(citations).toBeVisible();
  await expect(inspector.getByRole('button', { name: /Lecture 4/ })).toHaveCount(0);

  await citations.click();
  await inspector.getByRole('button', { name: /Lecture 4/ }).click();

  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
    'Lecture 4 — Eigenvectors',
  );
});

test('a number in the answer opens the exact passage, and an invented one is dropped', async ({
  page,
}) => {
  // Cites the passage whose text it recognises, as a model would.
  const stub = await stubProvider(page, (prompt) => {
    const system = JSON.parse(prompt).messages[0].content as string;
    const number = /\[\^(\d+)\]\nThe last paragraph/.exec(system)?.[1];
    return `It settles.[^${number}] It was invented.[^99]`;
  });
  await openApp(page);
  await enableStubbedProvider(page);
  const filler = Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i}.`);
  await createNote(page, 'Long lecture', '');
  const body = page.getByLabel('Start typing, or press / for blocks');
  await body.click();
  await page.keyboard.insertText(
    [...filler, 'The last paragraph settles it.'].join('\n'),
  );
  await page.evaluate(() => document.querySelector('.ProseMirror')!.scrollIntoView());
  const target = body.getByText('The last paragraph settles it.');

  await page.getByRole('button', { name: 'Show inspector' }).click();
  await page.getByRole('radio', { name: 'Ask', exact: true }).click();
  await ask(page, 'what settles it?');

  const reference = page.getByRole('button', { name: 'Passage 1, in “Long lecture”' });
  await expect(reference).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: /^Passage/ })).toHaveCount(1);
  expect(stub.prompts).toHaveLength(1);
  await expect(page.getByText('[^')).toHaveCount(0);
  await expect(target).not.toBeInViewport();
  await reference.click();
  await expect(target).toBeInViewport();
});

test('sends only the open note, and no hedge, at note scope', async ({ page }) => {
  const stub = await stubProvider(page);

  await openApp(page);
  await enableStubbedProvider(page);

  await createNote(
    page,
    'Lecture 4 — Eigenvectors',
    'A vector that the matrix does not rotate is called an eigenvector.',
  );
  await createNote(page, 'Course outline', 'Week by week plan.');

  await page.getByRole('button', { name: 'Show inspector' }).click();
  await page.getByRole('radio', { name: 'Ask', exact: true }).click();
  await ask(page, 'which vector keeps pointing the same way?');
  await expect(page.getByText(ANSWER)).toBeVisible({ timeout: 10_000 });

  // The regression that matters most: the default scope still sends one note.
  expect(stub.prompts[0]).toContain('Week by week plan');
  expect(stub.prompts[0]).not.toContain('does not rotate is called an eigenvector');
  expect(stub.prompts[0]).not.toContain('the search can miss a note');

  // And nothing to cite, so no sources row.
  await expect(page.locator('aside').getByText('Sources')).toHaveCount(0);
});

test('Mistral web search is opt-in in Settings, Ask and Agent', async ({ page }) => {
  const lookups: string[] = [];
  await page.route('https://api.mistral.ai/**', async (route) => {
    if (route.request().url().endsWith('/conversations')) {
      lookups.push(route.request().postData() ?? '');
      await route.fulfill({
        json: {
          outputs: [
            {
              type: 'message.output',
              content: [
                { type: 'text', text: 'Research finding' },
                {
                  type: 'tool_reference',
                  tool: 'web_search',
                  title: 'Study',
                  url: 'https://example.org/study',
                },
              ],
            },
          ],
        },
      });
    } else {
      await route.fulfill({
        contentType: 'text/event-stream',
        body: sseBody('Research answer [1]'),
      });
    }
  });
  await openApp(page, 'empty');
  await createNote(page, 'Private lecture', 'Private classroom notes');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { secrets } = await load('/src/lib/adapters/index.ts');
    const { useAiStore } = await load('/src/lib/state/aiStore.ts');
    const { useSettingsStore } = await load('/src/lib/state/settingsStore.ts');
    await secrets.set('ai.mistral.apiKey', 'placeholder');
    const model = { providerId: 'mistral', model: 'mistral-medium-latest' };
    await useSettingsStore
      .getState()
      .update({ aiFeatureModels: { ask: model, agent: model } });
    await useAiStore.getState().refreshProviders();
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: /^Agent( access)?$/ }).click();
  const setting = page.getByRole('switch', { name: 'Mistral web search' });
  await expect(setting).not.toBeChecked();
  await setting.click();
  await expect(setting).toBeChecked();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Show inspector' }).click();
  await page.getByRole('radio', { name: 'Ask', exact: true }).click();
  const web = page.getByRole('button', { name: 'Mistral web search' });
  await expect(web).toHaveAttribute('aria-pressed', 'false');
  await web.click();
  await ask(page, 'Recent research?');
  await expect(page.getByRole('button', { name: /example.org/ })).toBeVisible();
  expect(lookups).toHaveLength(1);
  expect(lookups[0]).not.toContain('Private');
  expect(JSON.parse(lookups[0]!)).toMatchObject({
    inputs: 'Recent research?',
    store: false,
  });
  await expect(web).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(web).toHaveAttribute('aria-pressed', 'false');
  await web.click();
  await expect(web).toHaveAttribute('aria-pressed', 'true');
  expect(lookups).toHaveLength(1);
});
