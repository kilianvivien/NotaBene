import { expect, test, type Page } from '@playwright/test';
import { openApp } from './app';

/**
 * Live text while recording (1.6, off by default). Only the platform is
 * faked — the recorder and `notabene-speech live` — by patching the adapter
 * objects in the page, as `transcription.spec.ts` does. No switch for it
 * exists in the app. The feed, the store, the strip and the transcript writer
 * are the real ones.
 */
async function fakePlatform(page: Page, mode: 'speaks' | 'crashes') {
  await page.evaluate(async (mode) => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { recorder, assets, liveTranscriber } = await load(
      '/src/lib/adapters/index.ts',
    );
    const { useSettingsStore } = await load('/src/lib/state/settingsStore.ts');
    const log = { frames: 0, started: 0, stopped: 0, discarded: [] as string[] };
    (window as unknown as { __live: typeof log }).__live = log;

    Object.assign(recorder, {
      supported: () => true,
      start: async (request: { id: string; onPcm?: (samples: Float32Array) => void }) => {
        // A second of microphone, as the tap would deliver it.
        for (let index = 0; index < 4; index += 1)
          request.onPcm?.(new Float32Array(4_000));
        return {
          id: request.id,
          mime: 'audio/mp4',
          startedAt: Date.now(),
          stop: () =>
            assets.put(new Blob([`audio ${request.id}`], { type: 'audio/mp4' }), {
              mime: 'audio/mp4',
            }),
          cancel: async () => undefined,
        };
      },
    });

    type Event = { type: string; [key: string]: unknown };
    Object.assign(liveTranscriber, {
      supported: () => true,
      start: (request: { onEvent: (event: Event) => void }) => {
        log.started += 1;
        let finish = () => undefined as void;
        let fail = (_error: unknown) => undefined as void;
        const done = new Promise<void>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        });
        done.catch(() => undefined);
        setTimeout(() => {
          request.onEvent({ type: 'ready' });
          if (mode === 'crashes') {
            fail(new Error('ASR_LIVE_CRASHED: signal 6'));
            return;
          }
          request.onEvent({
            type: 'final',
            text: 'Elastic demand reacts to price.',
            start: 0.5,
            end: 3,
            words: [],
          });
          request.onEvent({ type: 'volatile', text: 'in the long', start: 3, end: 4 });
        }, 50);
        return {
          done,
          send: async () => {
            log.frames += 1;
          },
          stop: async () => {
            log.stopped += 1;
            request.onEvent({
              type: 'final',
              text: 'In the long run it is more elastic.',
              start: 3,
              end: 6,
              words: [],
            });
            finish();
          },
          cancel: () => undefined,
        };
      },
      transcript: async () => ({ noteId: null, locale: null, finals: [] }),
      unwritten: async () => [],
      discard: async (id: string) => {
        log.discarded.push(id);
      },
    });

    const { settings, update } = useSettingsStore.getState();
    await update({
      recording: {
        ...settings.recording,
        transcription: {
          ...settings.recording.transcription,
          language: 'en',
          live: true,
        },
      },
    });
  }, mode);
}

async function openLecture(page: Page) {
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const commands = await load('/src/lib/commands/index.ts');
    const { useUiStore } = await load('/src/lib/state/uiStore.ts');
    const { useEditorStore } = await load('/src/lib/state/editorStore.ts');
    const note = await commands.createNoteCommand({ title: 'Elasticity' });
    useUiStore.getState().selectNote(note.value.id);
    await useEditorStore.getState().openNote(note.value.id);
  });
}

const strip = (page: Page) => page.getByRole('region', { name: 'Live text' });

test('live text shows while recording, never takes the caret, and becomes the transcript', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await fakePlatform(page, 'speaks');
  await openLecture(page);
  const editor = page.locator('.nb-prosemirror');
  await editor.click();
  await page.keyboard.press('Meta+Alt+r');

  await expect(strip(page).getByText('Elastic demand reacts to price.')).toBeVisible();
  await expect(strip(page).getByText('in the long')).toBeVisible();
  // Typing goes on into the note while the strip updates.
  await page.keyboard.type('price up, revenue down');
  await strip(page).getByText('Elastic demand reacts to price.').click({ force: true });
  await page.keyboard.type(' still typing');
  await expect(editor).toContainText('price up, revenue down still typing');

  await page.keyboard.press('Meta+Alt+r');
  await expect(
    page.getByText("The live text is saved as the lecture's transcript."),
  ).toBeVisible();
  const log = await page.evaluate(
    () => (window as unknown as { __live: { frames: number; stopped: number } }).__live,
  );
  expect(log.frames).toBeGreaterThanOrEqual(4);
  expect(log.stopped).toBe(1);
  const transcript = await page.evaluate(async () => {
    const { library } = await import(/* @vite-ignore */ '/src/lib/adapters/index.ts');
    const notes = await library.queryNotes({ scope: 'all', limit: 10 });
    const texts = await Promise.all(
      notes.map(
        async (note: { id: string }) => (await library.getNote(note.id)).plainText,
      ),
    );
    return texts.find((text: string) => text.includes('more elastic')) ?? '';
  });
  expect(transcript).toContain('Elastic demand reacts to price.');
  expect(transcript).toContain('In the long run it is more elastic.');
});

test('when live text fails the recording carries on and the strip says so', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await fakePlatform(page, 'crashes');
  await openLecture(page);
  await page.locator('.nb-prosemirror').click();
  await page.keyboard.press('Meta+Alt+r');
  await expect(strip(page).getByRole('status')).toHaveText(
    'Live text stopped: the speech recogniser stopped unexpectedly. The recording continues.',
  );
  await expect(
    page.getByRole('region', { name: 'Recording', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Meta+Alt+r');
  await expect(page.getByRole('region', { name: 'Lecture recording' })).toBeVisible();
  const started = await page.evaluate(
    () => (window as unknown as { __live: { started: number } }).__live.started,
  );
  expect(started).toBe(1); // never restarted
});
