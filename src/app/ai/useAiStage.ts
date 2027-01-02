import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { watchStage, type AiStage } from '@/lib/ai';
import { useAiStore } from '@/lib/state/aiStore';

/** What the run started with `beginRun` is doing, in words. */
export function useStageLabel(): string {
  const { t } = useTranslation();
  return t(`ai.stage.${useAiStore((state) => state.stage)}`);
}

/** The same for a surface that holds its own controller. */
export function useAiStage(): [label: string, watch: (signal: AbortSignal) => void] {
  const { t } = useTranslation();
  const [stage, setStage] = useState<AiStage>('reading');
  const watch = useCallback((signal: AbortSignal) => {
    setStage('reading');
    watchStage(signal, setStage);
  }, []);
  return [t(`ai.stage.${stage}`), watch];
}
