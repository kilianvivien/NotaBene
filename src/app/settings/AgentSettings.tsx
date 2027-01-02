import { Circle, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  FieldNote,
  FieldRow,
  FieldSection,
  FieldToggle,
  GlassButton,
} from '@/components/glass';
import { platformRuntime } from '@/lib/platform/runtime';
import { useMcpStore, type McpActivity } from '@/lib/state/mcpStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { cn } from '@/lib/utils/cn';
import { AgentInstructionsSettings } from './AgentInstructionsSettings';
import { AgentReasoningSettings } from './AgentReasoningSettings';
import { AgentReviewSettings } from './AgentReviewSettings';
import { ClaudeSettings } from './ClaudeSettings';
import { OwnAgentSettings } from './OwnAgentSettings';

export function AgentSettings() {
  const { t } = useTranslation();
  const settings = useSettingsStore((state) => state.settings);
  const update = useSettingsStore((state) => state.update);
  const activities = useMcpStore((state) => state.activities);
  const clearActivity = useMcpStore((state) => state.clearActivity);

  // A labelled row like every other switch in Settings: the switch alone
  // said nothing about what it turned on.
  const webSearch = (
    <FieldSection anchor="mistralWebSearch">
      <FieldRow label={t('ai.webTitle')} hint={t('ai.webHint')} align="end">
        <FieldToggle
          label={t('ai.webTitle')}
          checked={settings.mistralWebSearch}
          onChange={(enabled) => void update({ mistralWebSearch: enabled })}
        />
      </FieldRow>
    </FieldSection>
  );

  // The standing instructions belong to the in-app agent, which every build
  // has; only the server below is desktop-only.
  if (!platformRuntime.capabilities.mcpServer) {
    return (
      <div className="space-y-6">
        <AgentInstructionsSettings />
        <AgentReviewSettings />
        <AgentReasoningSettings />
        {webSearch}
        <FieldNote tone="notice">{t('mcp.desktopOnly')}</FieldNote>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <OwnAgentSettings />
      <AgentInstructionsSettings />
      <AgentReviewSettings />
      <AgentReasoningSettings />
      {webSearch}

      <ClaudeSettings />

      <FieldSection
        anchor="agentActivity"
        collapsible
        defaultOpen={false}
        title={t('mcp.activityTitle')}
        description={t('mcp.activityHint')}
      >
        <div className="nb-settings-card max-h-48 overflow-y-auto">
          {activities.length === 0 ? (
            <p className="px-3 py-2.5 text-[12px] text-nb-text-3">
              {t('mcp.noActivity')}
            </p>
          ) : (
            <ul className="divide-y divide-[var(--nb-divider)]">
              {activities.map((activity) => (
                <ActivityRow key={activity.id} activity={activity} />
              ))}
            </ul>
          )}
        </div>
        {activities.length > 0 && (
          <div className="mt-2 flex justify-end">
            <GlassButton size="sm" variant="ghost" onClick={clearActivity}>
              <Trash2 size={12} aria-hidden />
              {t('mcp.clearActivity')}
            </GlassButton>
          </div>
        )}
      </FieldSection>
    </div>
  );
}

function ActivityRow({ activity }: { activity: McpActivity }) {
  const { t } = useTranslation();
  return (
    <li className="flex items-start gap-2 px-3 py-2 text-[11px]">
      <Circle
        size={8}
        fill={
          activity.status === 'running'
            ? 'var(--nb-accent)'
            : activity.status === 'succeeded'
              ? 'var(--nb-success)'
              : 'var(--nb-danger)'
        }
        className={cn(
          'mt-1 shrink-0',
          activity.status === 'running'
            ? 'text-[var(--nb-accent)]'
            : activity.status === 'succeeded'
              ? 'text-[var(--nb-success)]'
              : 'text-[var(--nb-danger)]',
        )}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-nb-text">
          {t(`mcp.tool_${activity.method}`, { defaultValue: activity.method })}
          {activity.noteTitle
            ? ` · ${activity.noteTitle}`
            : activity.noteId
              ? ` · ${activity.noteId}`
              : ''}
        </p>
        <p className="truncate text-nb-text-3">
          {activity.agentName || t('mcp.unknownClient')} ·{' '}
          {new Date(activity.startedAt).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })}
          {activity.error ? ` · ${activity.error}` : ''}
        </p>
      </div>
    </li>
  );
}
