/**
 * What an AI run is doing, for the line beside its Stop button.
 *
 * Reported against the run's signal: whoever started it holds that already,
 * so nothing between the button and the provider has to pass a callback on.
 */
export type AiStage =
  'reading' | 'searching' | 'web' | 'waiting' | 'retrying' | 'repairing';

const watchers = new WeakMap<AbortSignal, (stage: AiStage) => void>();

export function watchStage(signal: AbortSignal, watcher: (stage: AiStage) => void): void {
  watchers.set(signal, watcher);
}

export function reportStage(signal: AbortSignal | undefined, stage: AiStage): void {
  if (signal && !signal.aborted) watchers.get(signal)?.(stage);
}
