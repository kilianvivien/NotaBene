/**
 * The student's own agent (plan §2.1), experimental. This build finds the
 * engines and tests them; it cannot hold a conversation yet, and says so.
 *
 * Nothing runs until a button is pressed: no search and no process.
 */
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FieldNote, FieldSection, GlassButton } from '@/components/glass';
import {
  checkAcpEngineCommand,
  listAcpEnginesCommand,
  type AcpResult,
} from '@/lib/commands/acpCommands';
import type { AcpCheck, AcpEngine, AcpErrorCode } from '@/lib/schema/acp';

export function OwnAgentSettings() {
  const { t } = useTranslation();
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

  async function check(id: string) {
    setChecking(id);
    const result = await checkAcpEngineCommand(id);
    setChecking(null);
    setChecks((current) => ({ ...current, [id]: result }));
  }

  return (
    <FieldSection
      anchor="ownAgent"
      title={t('ownAgent.title')}
      description={t('ownAgent.hint')}
    >
      <FieldNote tone="notice">{t('ownAgent.notYet')}</FieldNote>
      {engines && (
        <ul className="nb-settings-list mt-2">
          {engines.map((engine) => (
            <EngineRow
              key={engine.id}
              engine={engine}
              result={checks[engine.id]}
              checking={checking === engine.id}
              busy={checking !== null}
              onCheck={() => void check(engine.id)}
            />
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[11.5px] text-[var(--nb-danger)]">
          {t(`ownAgent.error.${error}`)}
        </p>
      )}
      <div className="mt-2 flex justify-end">
        <GlassButton
          size="sm"
          disabled={searching || checking !== null}
          onClick={() => void search()}
        >
          {t(
            searching
              ? 'ownAgent.searching'
              : engines
                ? 'ownAgent.searchAgain'
                : 'ownAgent.search',
          )}
        </GlassButton>
      </div>
    </FieldSection>
  );
}

function EngineRow({
  engine,
  result,
  checking,
  busy,
  onCheck,
}: {
  engine: AcpEngine;
  result?: AcpResult<AcpCheck>;
  checking: boolean;
  busy: boolean;
  onCheck(): void;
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
            )}
          </p>
        ) : (
          <code className="block break-all font-mono text-[11.5px] text-nb-text-2">
            {engine.install}
          </code>
        )}
      </div>
      {installed ? (
        <GlassButton
          size="sm"
          disabled={busy}
          aria-label={t('ownAgent.testNamed', { name: engine.name })}
          onClick={onCheck}
        >
          {t('ownAgent.test')}
        </GlassButton>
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
