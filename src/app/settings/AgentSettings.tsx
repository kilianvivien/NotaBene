import { Check, ChevronRight, Circle, Copy, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FieldNote,
  FieldRow,
  FieldSection,
  FieldToggle,
  GlassButton,
} from '@/components/glass';
import { MCP_CLIENTS, type McpClientDefinition, type McpClientId } from '@/lib/adapters';
import { platformRuntime } from '@/lib/platform/runtime';
import { useMcpStore, type McpActivity } from '@/lib/state/mcpStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { cn } from '@/lib/utils/cn';
import { AgentInstructionsSettings } from './AgentInstructionsSettings';
import { AgentReasoningSettings } from './AgentReasoningSettings';
import { AgentReviewSettings } from './AgentReviewSettings';
import { OwnAgentSettings } from './OwnAgentSettings';

export function AgentSettings() {
  const { t } = useTranslation();
  const settings = useSettingsStore((state) => state.settings);
  const update = useSettingsStore((state) => state.update);
  const status = useMcpStore((state) => state.status);
  const pending = useMcpStore((state) => state.pending);
  const error = useMcpStore((state) => state.error);
  const setupResult = useMcpStore((state) => state.setupResult);
  const activities = useMcpStore((state) => state.activities);
  const setEnabled = useMcpStore((state) => state.setEnabled);
  const setPreferredPort = useMcpStore((state) => state.setPreferredPort);
  const setScope = useMcpStore((state) => state.setScope);
  const rotateToken = useMcpStore((state) => state.rotateToken);
  const writeClientConfig = useMcpStore((state) => state.writeClientConfig);
  const clearActivity = useMcpStore((state) => state.clearActivity);
  const [port, setPort] = useState(String(settings.mcpPort));
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState<McpClientId | null>(null);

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

  async function setup(client: McpClientId) {
    try {
      const result = await writeClientConfig(client);
      if (client === 'custom') {
        await navigator.clipboard.writeText(result);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2_000);
      }
    } catch {
      // The store owns the user-visible error.
    }
  }

  return (
    <div className="space-y-6">
      <AgentInstructionsSettings />
      <AgentReviewSettings />
      <AgentReasoningSettings />
      {webSearch}
      <OwnAgentSettings />

      <FieldSection
        anchor="agentServer"
        title={t('mcp.serverSection')}
        description={t('mcp.loopbackHint')}
      >
        <FieldRow
          label={t('mcp.enable')}
          hint={
            status.running ? t('mcp.running', { port: status.port }) : t('mcp.stopped')
          }
          align="end"
        >
          <span className="flex items-center gap-2.5">
            <Circle
              size={8}
              fill={status.running ? 'var(--nb-success)' : 'var(--nb-text-3)'}
              className={status.running ? 'text-[var(--nb-success)]' : 'text-nb-text-3'}
              aria-hidden
            />
            <FieldToggle
              label={t('mcp.enable')}
              checked={settings.mcpEnabled}
              disabled={pending}
              onChange={(enabled) => void setEnabled(enabled)}
            />
          </span>
        </FieldRow>
        <FieldRow label={t('mcp.allowWrites')} align="end">
          <FieldToggle
            label={t('mcp.allowWrites')}
            checked={settings.mcpScope === 'write'}
            disabled={pending}
            onChange={(enabled) => void setScope(enabled ? 'write' : 'read')}
          />
        </FieldRow>
        <FieldRow label={t('mcp.preferredPort')} htmlFor="nb-mcp-port" align="end">
          <input
            id="nb-mcp-port"
            type="number"
            min={1024}
            max={65525}
            value={port}
            disabled={pending}
            onChange={(event) => setPort(event.target.value)}
            onBlur={() => {
              const next = Number(port);
              if (next !== settings.mcpPort) void setPreferredPort(next);
            }}
            className="h-7 w-24 rounded-nb-xs border border-[var(--nb-control-border)] bg-[var(--nb-control-surface)] px-2 text-right text-[12px] tabular-nums text-nb-text focus:outline-none focus:ring-2 focus:ring-[var(--nb-accent-ring)]"
          />
        </FieldRow>
        <FieldRow label={t('mcp.rotateToken')} hint={t('mcp.rotateHint')} align="end">
          <GlassButton size="sm" disabled={pending} onClick={() => void rotateToken()}>
            <RefreshCw size={12} aria-hidden />
            {t('mcp.rotate')}
          </GlassButton>
        </FieldRow>
      </FieldSection>

      {/* Same shape as the AI provider list: one row per client, expanded to
          show exactly which file is about to be edited. Five buttons in a row
          told the student nothing about what pressing one would do. */}
      <FieldSection
        anchor="agentClients"
        title={t('mcp.clientSetup')}
        description={t('mcp.clientSetupHint')}
      >
        <ul className="nb-settings-list">
          {MCP_CLIENTS.map((client) => (
            <ClientRow
              key={client.id}
              client={client}
              open={expanded === client.id}
              busy={pending}
              ready={status.running}
              onToggle={() =>
                setExpanded((current) => (current === client.id ? null : client.id))
              }
              onSetup={() => void setup(client.id)}
            />
          ))}
          <li className="flex min-h-10 items-center gap-2 py-1.5 pr-2 pl-[33px]">
            <span className="min-w-0 flex-1 text-[13px]">{t('mcp.otherClient')}</span>
            <GlassButton
              size="sm"
              disabled={!status.running || pending}
              onClick={() => void setup('custom')}
            >
              {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
              {copied ? t('mcp.copied') : t('mcp.copyConfig')}
            </GlassButton>
          </li>
        </ul>
        {!status.running && (
          <p className="mt-2 text-[11.5px] text-nb-text-3">{t('mcp.enableFirst')}</p>
        )}
        {setupResult && (
          <p className="mt-2 break-all text-[11.5px] text-[var(--nb-success)]">
            {setupResult === 'custom'
              ? t('mcp.configCopied')
              : t('mcp.configWritten', { path: setupResult })}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-2 text-[11.5px] text-[var(--nb-danger)]">
            {error}
          </p>
        )}
      </FieldSection>

      <FieldSection
        anchor="agentActivity"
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

function ClientRow({
  client,
  open,
  busy,
  ready,
  onToggle,
  onSetup,
}: {
  client: McpClientDefinition;
  open: boolean;
  busy: boolean;
  ready: boolean;
  onToggle(): void;
  onSetup(): void;
}) {
  const { t } = useTranslation();

  return (
    <li className={cn(open && 'bg-[var(--nb-inset-surface)]')}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)]"
      >
        <ChevronRight
          size={13}
          aria-hidden
          className={cn(
            'shrink-0 text-nb-text-3 transition-transform duration-[var(--nb-t-fast)]',
            open && 'rotate-90',
          )}
        />
        <span className="min-w-0 flex-1 truncate text-[13px]">{client.label}</span>
      </button>

      {open && (
        <div className="flex items-end gap-3 border-t border-[var(--nb-divider)] py-2.5 pr-3 pl-[33px]">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-[11.5px] leading-snug text-nb-text-2">
              {t(client.hintKey)}
            </p>
            <p className="text-[11.5px] text-nb-text-3">
              {t('mcp.willWrite')}{' '}
              <code className="break-all font-mono text-nb-text-2">{client.path}</code>
            </p>
          </div>
          <GlassButton
            size="sm"
            disabled={!ready || busy}
            title={!ready ? t('mcp.enableFirst') : undefined}
            onClick={onSetup}
          >
            {t('mcp.configure')}
          </GlassButton>
        </div>
      )}
    </li>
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
