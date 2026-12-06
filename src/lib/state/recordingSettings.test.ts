import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@/lib/adapters';
import { migrateSettings } from './settingsStore';

describe('recording settings', () => {
  it('start louder than the platform, with noise reduction off', () => {
    expect(migrateSettings({}).recording).toEqual(DEFAULT_SETTINGS.recording);
    expect(DEFAULT_SETTINGS.recording.gain).toBe(2);
    expect(DEFAULT_SETTINGS.recording.noiseSuppression).toBe(false);
  });

  it('keep a hand-edited file inside what the limiter can hold', () => {
    const recording = migrateSettings({
      recording: { deviceId: '', gain: 40, autoGain: 'yes', noiseSuppression: true },
    } as never).recording;
    expect(recording).toEqual({
      deviceId: null,
      gain: 4,
      autoGain: true,
      noiseSuppression: true,
      quality: 'standard',
      transcription: DEFAULT_SETTINGS.recording.transcription,
    });
    expect(migrateSettings({ recording: { gain: 0.1 } } as never).recording.gain).toBe(1);
  });

  it('record at standard quality unless Compact was chosen', () => {
    expect(DEFAULT_SETTINGS.recording.quality).toBe('standard');
    expect(
      migrateSettings({ recording: { quality: 'compact' } } as never).recording.quality,
    ).toBe('compact');
    expect(
      migrateSettings({ recording: { quality: 'tiny' } } as never).recording.quality,
    ).toBe('standard');
  });

  it('transcribe on this Mac unless the student chose otherwise', () => {
    expect(migrateSettings({}).recording.transcription).toEqual({
      engineId: 'apple-speech',
      language: 'auto',
      useCourseVocabulary: true,
      live: false,
    });
    const kept = migrateSettings({
      recording: {
        transcription: {
          engineId: 'mistral-api',
          language: 'fr',
          useCourseVocabulary: false,
        },
      },
    } as never).recording.transcription;
    expect(kept).toEqual({
      engineId: 'mistral-api',
      language: 'fr',
      useCourseVocabulary: false,
      live: false,
    });
    const edited = migrateSettings({
      recording: { transcription: { engineId: 'whisper', language: 'de' } },
    } as never).recording.transcription;
    expect(edited.engineId).toBe('apple-speech');
    expect(edited.language).toBe('auto');
  });

  it('keeps live text off unless it was explicitly turned on (1.6)', () => {
    const live = (value: unknown) =>
      migrateSettings({ recording: { transcription: { live: value } } } as never).recording
        .transcription.live;
    expect(live(undefined)).toBe(false);
    expect(live('yes')).toBe(false);
    expect(live(1)).toBe(false);
    expect(live(true)).toBe(true);
  });

  it('preserves an explicit Albert transcription choice across restarts', () => {
    expect(
      migrateSettings({
        recording: {
          transcription: {
            engineId: 'albert-api',
            language: 'auto',
            useCourseVocabulary: true,
          },
        },
      } as never).recording.transcription.engineId,
    ).toBe('albert-api');
  });
});
