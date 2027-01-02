/**
 * When the student sees the agent's plan before it runs. The default reviews
 * only larger or riskier tasks (`planNeedsReview`); a student who wants to see
 * every plan can say so. Follow-ups never wait either way — they continue a
 * task already seen.
 */
import { ListChecks, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ChoiceGroup, FieldSection } from '@/components/glass';
import type { AppSettings } from '@/lib/adapters';
import { useSettingsStore } from '@/lib/state/settingsStore';

export function AgentReviewSettings() {
  const { t } = useTranslation();
  const value = useSettingsStore((state) => state.settings.agentReview);
  const update = useSettingsStore((state) => state.update);
  // Kept as they are for when NotaBene's agent is chosen again.
  const ownAgent = useSettingsStore((state) => state.settings.agentEngine !== 'notabene');

  return (
    <FieldSection
      // Folded while it does nothing: the line that says why is enough.
      key={String(ownAgent)}
      collapsible={ownAgent}
      defaultOpen={!ownAgent}
      anchor="agentReview"
      title={t('agent.review.title')}
      description={t(ownAgent ? 'ownAgent.reviewOff' : 'agent.review.hint')}
    >
      <ChoiceGroup<AppSettings['agentReview']>
        label={t('agent.review.title')}
        disabled={ownAgent}
        value={value}
        onChange={(next) => void update({ agentReview: next })}
        options={[
          {
            value: 'large',
            icon: Zap,
            title: t('agent.review.large'),
            description: t('agent.review.largeHint'),
          },
          {
            value: 'always',
            icon: ListChecks,
            title: t('agent.review.always'),
            description: t('agent.review.alwaysHint'),
          },
        ]}
      />
    </FieldSection>
  );
}
