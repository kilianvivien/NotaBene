import { useState } from 'react';
import type { AiAvailability } from '@/lib/ai';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { WebToggle } from './WebSearch';

export function useWebSearch(
  availability: AiAvailability,
  busy: boolean,
  allowed = true,
) {
  const enabled = useSettingsStore((s) => s.settings.mistralWebSearch);
  const [selected, setSelected] = useState(false);
  const visible =
    enabled &&
    allowed &&
    availability.available &&
    availability.definition.id === 'mistral' &&
    availability.baseUrl.replace(/\/+$/, '') === 'https://api.mistral.ai/v1';
  return {
    control: visible ? (
      <WebToggle
        active={selected}
        disabled={busy}
        toggle={() => setSelected(!selected)}
      />
    ) : null,
    consume: () => {
      setSelected(false);
      return visible && selected;
    },
  };
}
