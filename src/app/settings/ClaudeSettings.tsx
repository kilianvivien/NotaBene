import { useTranslation } from 'react-i18next';
import { FieldRow, FieldSection, FieldToggle, GlassButton } from '@/components/glass';
import { claudeConnected, useMcpStore } from '@/lib/state/mcpStore';
import { useSettingsStore } from '@/lib/state/settingsStore';

/** The errors that have words of their own. Others are shown as they come. */
const SAID = ['CLAUDE_NOT_FOUND', 'CLAUDE_CONFIG_UNREADABLE', 'CLAUDE_CONFIG_UNWRITABLE'];

/**
 * Claude Code and the Claude app, in one switch. They are the only agents that
 * reach NotaBene from outside: the others work in the Agent panel.
 */
export function ClaudeSettings() {
  const { t } = useTranslation();
  const settings = useSettingsStore((state) => state.settings);
  const pending = useMcpStore((state) => state.pending);
  const error = useMcpStore((state) => state.error);
  const apps = useMcpStore((state) => state.claude);
  const setClaude = useMcpStore((state) => state.setClaude);
  const setEnabled = useMcpStore((state) => state.setEnabled);
  const setScope = useMcpStore((state) => state.setScope);
  const connected = claudeConnected(settings);

  function hint(): string {
    if (!connected || !apps) return t('mcp.claudeHint');
    if (apps.code && apps.desktop) return t('mcp.claudeBoth');
    return t(apps.code ? 'mcp.claudeCodeOnly' : 'mcp.claudeAppOnly');
  }

  return (
    <FieldSection
      anchor="agentServer"
      title={t('mcp.claudeTitle')}
      description={t('mcp.claudeDescription')}
    >
      <FieldRow label={t('mcp.connectClaude')} hint={hint()} align="end">
        <FieldToggle
          label={t('mcp.connectClaude')}
          checked={connected}
          disabled={pending}
          onChange={(on) => void setClaude(on)}
        />
      </FieldRow>
      <FieldRow label={t('mcp.allowWrites')} hint={t('mcp.allowWritesHint')} align="end">
        <FieldToggle
          label={t('mcp.allowWrites')}
          checked={settings.mcpScope === 'write'}
          disabled={pending}
          onChange={(enabled) => void setScope(enabled ? 'write' : 'read')}
        />
      </FieldRow>
      {/* Left on by an app that was set up before only Claude could be. */}
      {settings.mcpEnabled && !connected && !pending && (
        <FieldRow label={t('mcp.earlier')} hint={t('mcp.earlierHint')} align="end">
          <GlassButton size="sm" onClick={() => void setEnabled(false)}>
            {t('mcp.turnOff')}
          </GlassButton>
        </FieldRow>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[11.5px] text-[var(--nb-danger)]">
          {SAID.includes(error) ? t(`mcp.error.${error}`) : error}
        </p>
      )}
    </FieldSection>
  );
}
