import { expect, test, type Page } from '@playwright/test';
import { openApp } from './app';

/**
 * A lecture from the microphone to the review: record, type, stop, transcribe,
 * review. Only the platform is faked — the recorder and the speech helper,
 * which need the Mac — and only from here: the objects behind the adapters are
 * patched in the page, so no switch for it exists in the app. The engine, its
 * schemas, the pipeline, the stitching and the writer are the real ones.
 */
interface FakeSpeech {
  /** Thrown for this window, once or `always`. */
  failWindow?: { index: number; message: string; always?: boolean };
  /** Window 1 waits until `window.__speech.release()`. */
  hold?: boolean;
  installed?: string[];
}

async function fakePlatform(page: Page, speech: FakeSpeech = {}) {
  await page.evaluate(async (options) => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { asr, recorder, assets } = await load('/src/lib/adapters/index.ts');
    const { useSettingsStore } = await load('/src/lib/state/settingsStore.ts');
    const log = {
      prepared: [] as string[],
      released: [] as string[],
      cancelled: [] as string[],
      calls: [] as { index: number; locale: string; context: string[] }[],
      release: () => undefined as void,
    };
    (window as unknown as { __speech: typeof log }).__speech = log;
    const held = new Promise<void>((resolve) => {
      log.release = resolve;
    });
    const installed = options.installed ?? ['en-US', 'fr-FR'];

    Object.assign(recorder, {
      supported: () => true,
      start: async ({ id }: { id: string }) => ({
        id,
        mime: 'audio/mp4',
        // Ten seconds in, so an anchor typed now has an offset worth reading.
        startedAt: Date.now() - 10_000,
        stop: () =>
          assets.put(new Blob([`audio ${id}`], { type: 'audio/mp4' }), {
            mime: 'audio/mp4',
          }),
        cancel: async () => undefined,
      }),
    });
    const word = (text: string, start: number, confidence = 0.95) => ({
      text,
      start,
      end: start + 0.4,
      confidence,
    });
    const windows = [
      [
        {
          start: 2,
          end: 9,
          text: 'Elastic demand reacts to price.',
          words: [
            word('Elastic', 2),
            word('demand', 3),
            word('reacts', 4),
            word('to', 5),
            word('price.', 6, 0.2),
          ],
        },
        {
          start: 40,
          end: 46,
          text: 'In the long run it is more elastic.',
          words: [],
        },
      ],
      [
        {
          start: 5,
          end: 11,
          text: 'That will be on the midterm.',
          words: [],
        },
      ],
    ];
    let failed = false;
    Object.assign(asr, {
      supported: () => true,
      prepare: async ({ jobId }: { jobId: string }) => {
        log.prepared.push(jobId);
        return {
          jobId,
          durationMs: 420_000,
          windows: [
            { index: 0, startMs: 0, endMs: 300_000 },
            { index: 1, startMs: 297_000, endMs: 420_000 },
          ],
        };
      },
      cancel: async (jobId: string) => {
        log.cancelled.push(jobId);
        log.release();
      },
      release: async (jobId: string) => {
        log.released.push(jobId);
      },
      appleStatus: async () => ({
        available: true,
        languages: ['en-US', 'fr-FR'].map((locale) => ({
          locale,
          status: installed.includes(locale) ? 'installed' : 'supported',
        })),
      }),
      appleDetect: async () => ({ language: 'en-US', scores: { 'en-US': 0.9 } }),
      appleTranscribe: async (
        _job: string,
        index: number,
        locale: string,
        context: string[],
      ) => {
        log.calls.push({ index, locale, context });
        if (options.hold && index === 1) await held;
        const fail = options.failWindow;
        if (fail?.index === index && (fail.always || !failed)) {
          failed = true;
          throw new Error(fail.message);
        }
        return { language: locale, segments: windows[index] };
      },
    });
    const { settings, update } = useSettingsStore.getState();
    await update({
      recording: {
        ...settings.recording,
        transcription: { ...settings.recording.transcription, engineId: 'apple-speech' },
      },
    });
  }, speech);
}

const speechLog = (page: Page) =>
  page.evaluate(() => {
    const { prepared, released, cancelled, calls } = (
      window as unknown as {
        __speech: {
          prepared: string[];
          released: string[];
          cancelled: string[];
          calls: { index: number; locale: string; context: string[] }[];
        };
      }
    ).__speech;
    return { prepared, released, cancelled, calls };
  });

/** Record a short lecture the way a student does, with two lines typed in it. */
async function recordLecture(page: Page) {
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const commands = await load('/src/lib/commands/index.ts');
    const { useUiStore } = await load('/src/lib/state/uiStore.ts');
    const { useEditorStore } = await load('/src/lib/state/editorStore.ts');
    const course = await commands.createCourseCommand({ name: 'Economics' });
    const note = await commands.createNoteCommand({
      title: 'Elasticity',
      courseId: course.value.id,
    });
    useUiStore.getState().selectNote(note.value.id);
    await useEditorStore.getState().openNote(note.value.id);
  });
  const editor = page.locator('.nb-prosemirror');
  await editor.click();
  await page.keyboard.press('Meta+Alt+r');
  await expect(
    page.getByRole('region', { name: 'Recording', exact: true }),
  ).toBeVisible();
  await page.keyboard.type('price up, revenue down');
  await page.keyboard.press('Enter');
  await page.keyboard.type('see slope');
  await expect(editor.locator('[data-audio-anchor]')).toHaveCount(2);
  await page.keyboard.press('Meta+Alt+r');
  await expect(page.getByRole('region', { name: 'Lecture recording' })).toBeVisible();
}

const player = (page: Page) => page.getByRole('region', { name: 'Lecture recording' });

async function transcribe(page: Page, into?: 'New note') {
  await player(page).getByRole('button', { name: 'Transcribe recording' }).click();
  const popover = page.getByRole('dialog', { name: 'Transcribe' });
  await expect(popover.getByText('On this Mac')).toBeVisible();
  if (into) {
    await popover.getByRole('button', { name: /Where the text goes/ }).click();
    await page.getByRole('menuitemradio', { name: into }).click();
  }
  await popover.getByRole('button', { name: 'Transcribe', exact: true }).click();
}

async function reviewWith(page: Page, answer: object) {
  await page.route('**/chat/completions', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [
          { finish_reason: 'stop', message: { content: JSON.stringify(answer) } },
        ],
      }),
    }),
  );
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'AI providers' }).click();
  await page
    .getByRole('button', { name: /Ollama/ })
    .first()
    .click();
  await page.getByRole('checkbox', { name: 'Use this local runtime' }).check();
  await page.getByRole('button', { name: 'Close' }).click();
  await player(page)
    .getByRole('button', { name: 'Review against the recording' })
    .click();
  const popover = page.getByRole('dialog', { name: 'Review' });
  await expect(popover.getByRole('checkbox')).toHaveCount(3);
  await popover.getByRole('button', { name: 'Review', exact: true }).click();
}

const ANSWER = {
  missed: [{ note: 0, said: 0, text: 'More elastic in the long run.' }],
  stressed: [{ said: 1, quote: 'That will be on the midterm.' }],
  tasks: [],
};

test('a lecture: record, type, stop, transcribe into the note, review', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await fakePlatform(page);
  await recordLecture(page);
  await transcribe(page);

  const editor = page.locator('.nb-prosemirror');
  await expect(editor.getByRole('heading', { name: 'Transcript' })).toBeVisible();
  await expect(editor).toContainText('7:00 · English · transcribed on this Mac');
  await expect(editor).toContainText('In the long run it is more elastic.');
  await expect(editor).toContainText('That will be on the midterm.');
  // The doubtful word is marked for a second listen; nothing else is.
  await expect(editor.locator('mark')).toHaveText(['price.']);
  // Window 1 starts at 4:57, and its times are its own.
  const offsets = await editor
    .locator('[data-audio-anchor]')
    .evaluateAll((blocks) =>
      blocks.map((block) =>
        Number(block.getAttribute('data-audio-anchor')!.split('@')[1]),
      ),
    );
  expect(offsets).toContain(302_000);
  // One recording, named by the student's lines and by the transcript alike.
  const ids = await editor
    .locator('[data-audio-anchor]')
    .evaluateAll((blocks) => [
      ...new Set(
        blocks.map((block) => block.getAttribute('data-audio-anchor')!.split('@')[0]),
      ),
    ]);
  expect(ids).toHaveLength(1);

  const log = await speechLog(page);
  expect(log.calls.map((call) => [call.index, call.locale])).toEqual([
    [0, 'en-US'],
    [1, 'en-US'],
  ]);
  expect(log.released).toEqual(log.prepared);

  await reviewWith(page, ANSWER);
  const panel = page.getByRole('complementary', { name: 'Details' });
  await expect(panel.getByText('More elastic in the long run.')).toBeVisible();
  await panel.getByRole('button', { name: 'Accept all — Points missed' }).click();
  await panel.getByRole('button', { name: 'Add 1 to the note' }).click();
  await expect(editor.locator('aside')).toContainText('From the lecture · 0:02');
});

test('a transcript in a note of its own is found by the review of the lecture', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await fakePlatform(page);
  await recordLecture(page);
  await transcribe(page, 'New note');

  await player(page)
    .getByRole('button', { name: /1 to review|Open transcript/ })
    .last()
    .click();
  const editor = page.locator('.nb-prosemirror');
  await expect(editor).toContainText('Transcript of Elasticity');
  // Its audio is a row of its own, so its markers play here too.
  await expect(editor.locator('.nb-audio-anchor').first()).toBeAttached();
  // A transcript is not a thing to review.
  await expect(
    player(page).getByRole('button', { name: 'Review against the recording' }),
  ).toHaveCount(0);

  await page.getByText('Elasticity', { exact: true }).first().click();
  await expect(editor).toContainText('price up, revenue down');
  await reviewWith(page, ANSWER);
  const panel = page.getByRole('complementary', { name: 'Details' });
  await panel.getByRole('button', { name: 'Accept all — Points missed' }).click();
  await panel.getByRole('button', { name: 'Accept all — Stressed moments' }).click();
  await panel.getByRole('button', { name: 'Add 2 to the note' }).click();
  await expect(editor.locator('aside')).toContainText('More elastic in the long run.');
  // The student's own note is not marked: the stressed words are in the other.
  await expect(editor.locator('mark')).toHaveCount(0);
});

test('a window is retried once, and a lasting failure writes nothing', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await fakePlatform(page, {
    failWindow: { index: 1, message: 'ASR_TIMEOUT: stopped responding' },
  });
  await recordLecture(page);
  await transcribe(page);
  const editor = page.locator('.nb-prosemirror');
  await expect(editor).toContainText('That will be on the midterm.');
  expect((await speechLog(page)).calls.map((call) => call.index)).toEqual([0, 1, 1]);

  await openApp(page, 'empty');
  await fakePlatform(page, {
    failWindow: { index: 1, message: 'ASR_TIMEOUT: stopped responding', always: true },
  });
  await recordLecture(page);
  await transcribe(page);
  await player(page).getByRole('button', { name: 'Couldn’t transcribe' }).click();
  const popover = page.getByRole('dialog', { name: 'Transcribe' });
  await expect(popover).toContainText('Speech recognition stopped responding.');
  await expect(popover.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(editor.getByRole('heading', { name: 'Transcript' })).toHaveCount(0);
  const log = await speechLog(page);
  expect(log.released).toEqual(log.prepared);
});

test('stopping a transcription kills the helper and writes nothing', async ({ page }) => {
  await openApp(page, 'empty');
  await fakePlatform(page, { hold: true });
  await recordLecture(page);
  await transcribe(page);
  await expect.poll(async () => (await speechLog(page)).calls.length).toBe(2);
  await player(page).getByRole('button', { name: 'Stop', exact: true }).click();
  await expect
    .poll(async () => (await speechLog(page)).released)
    .toEqual((await speechLog(page)).prepared);
  expect((await speechLog(page)).cancelled).toHaveLength(1);
  await expect(
    page.locator('.nb-prosemirror').getByRole('heading', { name: 'Transcript' }),
  ).toHaveCount(0);
  await expect(
    player(page).getByRole('button', { name: 'Transcribe recording' }),
  ).toBeVisible();
});

test('a language that is not installed is named before any audio is read', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await fakePlatform(page, { installed: [] });
  await recordLecture(page);
  await transcribe(page);
  await player(page).getByRole('button', { name: 'Couldn’t transcribe' }).click();
  await expect(page.getByRole('dialog', { name: 'Transcribe' })).toContainText(
    'The speech model for this language is not installed.',
  );
  expect((await speechLog(page)).prepared).toEqual([]);
});
