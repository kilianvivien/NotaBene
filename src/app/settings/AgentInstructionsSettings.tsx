/**
 * The agent's standing instructions (plan §3.2, item 4): conventions the
 * student would otherwise repeat in every request. Saved when the field loses
 * focus, so typing is not a stream of settings writes.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FieldSection } from '@/components/glass';
import { MAX_AGENT_INSTRUCTIONS, useSettingsStore } from '@/lib/state/settingsStore';

export function AgentInstructionsSettings() {
  const { t } = useTranslation();
  const saved = useSettingsStore((state) => state.settings.agentInstructions);
  const update = useSettingsStore((state) => state.update);
  const [draft, setDraft] = useState(saved);

  useEffect(() => setDraft(saved), [saved]);

  return (
    <FieldSection
      anchor="agentInstructions"
      title={t('agent.instructions.title')}
      description={t('agent.instructions.hint')}
    >
      <textarea
        id="nb-agent-instructions"
        aria-label={t('agent.instructions.title')}
        rows={5}
        value={draft}
        maxLength={MAX_AGENT_INSTRUCTIONS}
        placeholder={t('agent.instructions.placeholder')}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== saved) void update({ agentInstructions: draft });
        }}
        className="w-full resize-y rounded-nb-sm border border-[var(--nb-control-border)] bg-[var(--nb-control-surface)] px-2.5 py-2 text-[12.5px] leading-relaxed text-nb-text outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]"
      />
      <p className="mt-1 text-right text-[11px] tabular-nums text-nb-text-3">
        {t('agent.instructions.count', {
          count: draft.length,
          max: MAX_AGENT_INSTRUCTIONS,
        })}
      </p>
    </FieldSection>
  );
}
