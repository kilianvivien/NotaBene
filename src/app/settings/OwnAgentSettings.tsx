/**
 * Who works in Agent mode (plan §2.1): NotaBene's agent, or an engine of the
 * student's own. Choosing the second card only opens the list; the change is
 * made on an engine's own button, and until then nothing is different.
 *
 * Looking for engines only looks at files. Nothing starts before *Test*.
 */
import { Bot, Check, Copy, Terminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChoiceGroup, FieldNote, FieldSection, GlassButton } from '@/components/glass';
import { AGENT_ENGINES, type AgentEngine } from '@/lib/adapters';
import {
  acpChatStorageCommand,
  checkAcpEngineCommand,
  chooseAgentEngineCommand,
  clearAcpChatsCommand,
  isAcpChatBusy,
  listAcpEnginesCommand,
  type AcpResult,
} from '@/lib/commands/acpCommands';
import type { AcpChatStorage, AcpCheck, AcpEngine, AcpErrorCode } from '@/lib/schema/acp';
import { useAcpStore } from '@/lib/state/acpStore';
import { useAiStore } from '@/lib/state/aiStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { formatBytes } from '@/lib/utils/formatBytes';

export function OwnAgentSettings() {
  const { t } = useTranslation();
  const chosen = useSettingsStore((state) => state.settings.agentEngine);
  const running = useAiStore((state) => state.running) === 'agent';
  const talking = useAcpStore((state) => isAcpChatBusy(state.chat));
  const [listed, setListed] = useState(chosen !== 'notabene');
  /** A choice that would stop the agent at work, until it is confirmed. */
  const [leaving, setLeaving] = useState<AgentEngine | null>(null);
  const [engines, setEngines] = useState<AcpEngine[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<AcpErrorCode | null>(null);
  const [checks, setChecks] = useState<Record<string, AcpResult<AcpCheck>>>({});
  const [checking, setChecking] = useState<string | null>(null);

  async function search() {
    setSearching(true);
    const found = await listAcpEnginesCommand();
    setSearching(false);
    setChecks({});
    setError(found.ok ? null : found.code);
    if (found.ok) setEngines(found.value);
  }
  useEffect(() => {
    if (listed) void search();
  }, [listed]);

  async function check(id: string) {
    setChecking(id);
    const result = await checkAcpEngineCommand(id);
    setChecking(null);
    setChecks((current) => ({ ...current, [id]: result }));
  }

  async function choose(engine: AgentEngine, sure = false) {
    if (engine !== chosen) {
      if (talking && !sure) return setLeaving(engine);
      await chooseAgentEngineCommand(engine);
    }
    setLeaving(null);
    setListed(engine !== 'notabene');
  }

  return (
    <FieldSection
      anchor="ownAgent"
      title={t('ownAgent.title')}
      description={t('ownAgent.hint')}
    >
      <ChoiceGroup<'notabene' | 'own'>
        label={t('ownAgent.title')}
        value={listed ? 'own' : 'notabene'}
        disabled={running}
        onChange={(next) => (next === 'own' ? setListed(true) : void choose('notabene'))}
        options={[
          {
            value: 'notabene',
            icon: Bot,
            title: t('ownAgent.notabene'),
            description: t('ownAgent.notabeneHint'),
          },
          {
            value: 'own',
            icon: Terminal,
            title: t('ownAgent.own'),
            badge: t('ownAgent.experimental'),
            description: t('ownAgent.ownHint'),
          },
        ]}
      />
      {running && (
        <p className="mt-2 text-[11.5px] text-nb-text-3">{t('ownAgent.runningHint')}</p>
      )}
      {leaving && (
        <div role="alert" className="mt-2">
          <FieldNote tone="notice">{t('ownAgent.leaveWarning')}</FieldNote>
          <div className="mt-2 flex justify-end gap-1.5">
            <GlassButton size="sm" onClick={() => setLeaving(null)}>
              {t('ai.cancel')}
            </GlassButton>
            <GlassButton
              size="sm"
              variant="accent"
              onClick={() => void choose(leaving, true)}
            >
              {t('ownAgent.leave')}
            </GlassButton>
          </div>
        </div>
      )}
      {listed && (
        <>
          {chosen === 'notabene' && (
            <p className="mt-3 text-[11.5px] text-nb-text-2">{t('ownAgent.pickOne')}</p>
          )}
          {engines && (
            <ul className="nb-settings-list mt-2">
              {engines.map((engine) => (
                <EngineRow
                  key={engine.id}
                  engine={engine}
                  chosen={chosen === engine.id}
                  result={checks[engine.id]}
                  checking={checking === engine.id}
                  busy={checking !== null}
                  locked={running}
                  onCheck={() => void check(engine.id)}
                  onChoose={() => {
                    const known = AGENT_ENGINES.find((id) => id === engine.id);
                    if (known) void choose(known);
                  }}
                />
              ))}
            </ul>
          )}
          {error && (
            <p role="alert" className="mt-2 text-[11.5px] text-[var(--nb-danger)]">
              {t(`ownAgent.error.${error}`)}
            </p>
          )}
          {/* With everything found there is nothing to look for again. */}
          {(!engines || engines.some((engine) => engine.presence !== 'installed')) && (
            <div className="mt-2 flex justify-end">
              <GlassButton
                size="sm"
                disabled={searching || checking !== null}
                onClick={() => void search()}
              >
                {t(searching ? 'ownAgent.searching' : 'ownAgent.searchAgain')}
              </GlassButton>
            </div>
          )}
        </>
      )}
      <SavedChats />
    </FieldSection>
  );
}

/** One line, and only when there is something to clear: also for a student who
 * went back to NotaBene's agent, whose conversations would be out of sight. */
function SavedChats() {
  const { t } = useTranslation();
  const locale = useSettingsStore((state) => state.settings.locale);
  const [stored, setStored] = useState<AcpChatStorage | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<AcpErrorCode | null>(null);

  async function look() {
    const found = await acpChatStorageCommand();
    if (found.ok) setStored(found.value);
    else setError(found.code);
  }
  useEffect(() => void look(), []);

  async function clear() {
    setAsking(false);
    setError(null);
    const cleared = await clearAcpChatsCommand();
    if (!cleared.ok) setError(cleared.code);
    await look();
  }

  if (!stored?.count && !error) return null;
  return (
    <div className="mt-3">
      {!!stored?.count && (
        <div className="flex items-center gap-3 px-1">
          <p className="min-w-0 flex-1 text-[11.5px] leading-snug text-nb-text-2">
            {t('ownAgent.chats.stored', {
              count: stored.count,
              size: formatBytes(stored.bytes, locale),
            })}{' '}
            <span className="text-nb-text-3">{t('ownAgent.chats.storedHint')}</span>
          </p>
          {!asking && (
            <GlassButton size="sm" onClick={() => setAsking(true)}>
              {t('ownAgent.chats.clear')}
            </GlassButton>
          )}
        </div>
      )}
      {asking && (
        <div role="alert">
          <FieldNote tone="notice">{t('ownAgent.chats.clearWarning')}</FieldNote>
          <div className="mt-2 flex justify-end gap-1.5">
            <GlassButton size="sm" onClick={() => setAsking(false)}>
              {t('ai.cancel')}
            </GlassButton>
            <GlassButton size="sm" variant="danger" onClick={() => void clear()}>
              {t('ownAgent.chats.clearSure')}
            </GlassButton>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[11.5px] text-[var(--nb-danger)]">
          {t(`ownAgent.error.${error}`)}
        </p>
      )}
    </div>
  );
}

function EngineRow({
  engine,
  chosen,
  result,
  checking,
  busy,
  locked,
  onCheck,
  onChoose,
}: {
  engine: AcpEngine;
  chosen: boolean;
  result?: AcpResult<AcpCheck>;
  checking: boolean;
  busy: boolean;
  /** NotaBene's agent is at work. */
  locked: boolean;
  onCheck(): void;
  onChoose(): void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const installed = engine.presence === 'installed';

  function state(): string {
    if (checking) return t('ownAgent.checking');
    if (!installed) return t(`ownAgent.${engine.presence}`, { name: engine.name });
    if (!result) return t('ownAgent.installed');
    if (!result.ok) return t(`ownAgent.error.${result.code}`);
    return t(result.value.signedIn ? 'ownAgent.ready' : 'ownAgent.signedOut', {
      name: engine.name,
      version: result.value.version ?? '',
    });
  }

  async function copy() {
    await navigator.clipboard.writeText(engine.install);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2_000);
  }

  return (
    <li className="flex min-h-10 items-start gap-3 px-3 py-2">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-[13px]">
          {engine.name} <span className="text-nb-text-3">· {engine.maker}</span>
        </p>
        <p
          role="status"
          className={
            result && !result.ok
              ? 'text-[11.5px] text-[var(--nb-danger)]'
              : 'text-[11.5px] text-nb-text-2'
          }
        >
          {state()}
        </p>
        {installed ? (
          <p className="text-[11.5px] text-nb-text-3">
            {t(
              engine.readsWithoutAsking ? 'ownAgent.readsFreely' : 'ownAgent.asksToRead',
              { name: engine.name },
            )}
          </p>
        ) : (
          <code className="block break-all font-mono text-[11.5px] text-nb-text-2">
            {engine.install}
          </code>
        )}
        {!engine.tried && (
          <p className="text-[11.5px] text-nb-text-3">
            {t('ownAgent.untried', { name: engine.name })}
          </p>
        )}
      </div>
      {installed ? (
        <div className="flex shrink-0 items-center gap-1.5">
          <GlassButton
            size="sm"
            disabled={busy}
            aria-label={t('ownAgent.testNamed', { name: engine.name })}
            onClick={onCheck}
          >
            {t('ownAgent.test')}
          </GlassButton>
          {chosen ? (
            <span className="flex items-center gap-1 px-1.5 text-[11.5px] font-medium text-[var(--nb-accent)]">
              <Check size={12} aria-hidden />
              {t('ownAgent.chosen')}
            </span>
          ) : (
            <GlassButton
              size="sm"
              variant="accent"
              disabled={locked || (result?.ok === false && !busy)}
              aria-label={t('ownAgent.useNamed', { name: engine.name })}
              onClick={onChoose}
            >
              {t('ownAgent.use')}
            </GlassButton>
          )}
        </div>
      ) : (
        <GlassButton
          size="sm"
          aria-label={t('ownAgent.copyNamed', { name: engine.name })}
          onClick={() => void copy()}
        >
          {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
          {t(copied ? 'mcp.copied' : 'ownAgent.copy')}
        </GlassButton>
      )}
    </li>
  );
}
