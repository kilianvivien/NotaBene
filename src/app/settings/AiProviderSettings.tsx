/**
 * AI providers.
 *
 * Two panes of one idea: which providers you have connected, and which model
 * each feature should use. Everything here is optional — the app works with no
 * provider at all, and every AI affordance elsewhere says "connect a provider"
 * rather than failing.
 *
 * The list is an accordion, not eight stacked cards. A student uses one
 * provider, occasionally two; laying every provider out with a key field, a
 * Save and a Test each made a pane full of irrelevant boxes. Collapsed, a row
 * states the only thing that matters from
 * outside — connected or not — and expanding is the gesture that says "this is
 * the one I care about".
 *
 * The key field is write-only. A stored key is never read back into the
 * webview; the pane learns that a provider is configured from
 * `SecretsAdapter.listKeys`, which returns names. A settings screen that can
 * display your key is a settings screen that can leak it into a screenshot.
 */
import {
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  HardDrive,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { FieldSection, GlassButton, GlassSelect } from '@/components/glass';
import { secrets } from '@/lib/adapters';
import type { AppSettings } from '@/lib/adapters';
import type { AppleFmPreflight, AppleFmStatus } from '@/lib/adapters';
import {
  AI_FEATURES,
  AI_PROVIDERS,
  baseUrlFor,
  isLoopbackUrl,
  isProviderUsable,
  loadProvider,
  modelDisplayName,
  modelsFor,
  resolveFeature,
  runAi,
  secretKeyFor,
  supportsModelDetection,
  type AiFeature,
  type ProviderDefinition,
} from '@/lib/ai';
import { quickReasoningEffort } from '@/lib/ai/budgets';
import { useAiStore } from '@/lib/state/aiStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { useAppleFmStore } from '@/lib/state/appleFmStore';
import { cn } from '@/lib/utils/cn';

export function AiProviderSettings() {
  const { t } = useTranslation();
  const settings = useSettingsStore((state) => state.settings);
  const configured = useAiStore((state) => state.configuredProviderIds);
  const refreshProviders = useAiStore((state) => state.refreshProviders);
  const refreshLocalModels = useAiStore((state) => state.refreshLocalModels);
  const refreshAppleFm = useAppleFmStore((state) => state.refresh);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    void refreshProviders();
    void (async () => {
      // Keep the preflight snapshot ordered before the managed-server probe.
      // Otherwise a slow licence check could overwrite the running status
      // that `refreshLocalModels` just established.
      await refreshAppleFm();
      // Forced: this is the one screen where the user is looking straight at the
      // answer, and a throttled probe would show them a runtime they just quit.
      await refreshLocalModels(settings, true);
    })();
    // Deliberately on mount only — `settings` changes on every keystroke in the
    // base-URL field, and each one would be a probe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshProviders, refreshLocalModels, refreshAppleFm]);

  const connectedCount = AI_PROVIDERS.filter((definition) =>
    isProviderUsable(definition, settings, configured),
  ).length;

  return (
    <div className="flex flex-col gap-6">
      <FieldSection
        anchor="aiProviderList"
        title={t('ai.providersSection')}
        description={
          connectedCount
            ? t('ai.connectedCount', { count: connectedCount })
            : t('ai.noneConnected')
        }
      >
        <ul className="nb-settings-list">
          {AI_PROVIDERS.map((definition) => (
            <ProviderRow
              key={definition.id}
              definition={definition}
              connected={configured.includes(definition.id)}
              open={expanded === definition.id}
              onToggle={() =>
                setExpanded((current) =>
                  current === definition.id ? null : definition.id,
                )
              }
            />
          ))}
        </ul>
      </FieldSection>

      <FieldSection
        anchor="aiFeatureModels"
        title={t('ai.featureModels')}
        description={t('ai.featureModelsHint')}
      >
        <div className="nb-settings-list">
          <FeatureRow feature="default" settings={settings} />
        </div>
        <PerFeatureModels settings={settings} />
      </FieldSection>
    </div>
  );
}

/**
 * The fifteen features that can each have a model of their own, folded under
 * one line. Most students pick one model and never think about it again, and
 * a column of fifteen identical "Default" rows was the bulk of the pane; the
 * line says how many are set, and opens by itself when any is.
 */
function PerFeatureModels({ settings }: { settings: AppSettings }) {
  const { t } = useTranslation();
  const features = AI_FEATURES.filter((feature) => feature !== 'default');
  const customised = features.filter(
    (feature) => settings.aiFeatureModels[feature]?.providerId,
  ).length;
  const [open, setOpen] = useState(customised > 0);
  const listId = useId();

  return (
    <div className="mt-2.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((current) => !current)}
        className="flex items-center gap-1.5 rounded-full py-1 pr-2 text-[12.5px] text-nb-text-2 transition-colors duration-[var(--nb-t-fast)] hover:text-nb-text"
      >
        <ChevronRight
          size={13}
          aria-hidden
          className={cn(
            'shrink-0 text-nb-text-3 transition-transform duration-[var(--nb-t-fast)]',
            open && 'rotate-90',
          )}
        />
        {t('ai.featureModelsPerFeature')}
        {customised > 0 && (
          <span className="rounded-full bg-[var(--nb-hover)] px-1.5 text-[11px] text-nb-text-3">
            {t('ai.featureModelsCustomised', { count: customised })}
          </span>
        )}
      </button>
      {open && (
        <div id={listId} className="nb-settings-list mt-1.5">
          {features.map((feature) => (
            <FeatureRow key={feature} feature={feature} settings={settings} />
          ))}
        </div>
      )}
    </div>
  );
}

function appleFmStatusText(
  t: TFunction,
  preflight: AppleFmPreflight | null,
  status: AppleFmStatus,
  pending: boolean,
  error: string | null,
): string {
  if (pending) return t('ai.apple.starting');
  if (status.running) return t('ai.apple.running');
  if (!preflight) {
    return error ? t('ai.apple.startFailed', { detail: error }) : t('ai.apple.checking');
  }
  if (!preflight.installed || !preflight.osOk) return t('ai.apple.needsMacOs27');
  if (!preflight.licensed) return t('ai.apple.needsLicense');
  if (preflight.model === 'not_eligible') return t('ai.apple.notEligible');
  if (preflight.model === 'intelligence_off') return t('ai.apple.intelligenceOff');
  if (preflight.model === 'not_ready') return t('ai.apple.notReady');
  if (preflight.model === 'unknown') {
    return preflight.detail
      ? t('ai.apple.unavailableDetail', { detail: preflight.detail })
      : t('ai.apple.unavailable');
  }
  return error ? t('ai.apple.startFailed', { detail: error }) : t('ai.apple.unavailable');
}

function ProviderRow({
  definition,
  connected,
  open,
  onToggle,
}: {
  definition: ProviderDefinition;
  connected: boolean;
  open: boolean;
  onToggle(): void;
}) {
  const { t } = useTranslation();
  const settings = useSettingsStore((state) => state.settings);
  const update = useSettingsStore((state) => state.update);
  const refreshProviders = useAiStore((state) => state.refreshProviders);
  const refreshLocalModels = useAiStore((state) => state.refreshLocalModels);
  const detected = useAiStore((state) => state.localModels);
  const applePreflight = useAppleFmStore((state) => state.preflight);
  const appleStatus = useAppleFmStore((state) => state.status);
  const applePending = useAppleFmStore((state) => state.pending);
  const appleError = useAppleFmStore((state) => state.error);
  const setAppleEnabled = useAppleFmStore((state) => state.setEnabled);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [licenseCopied, setLicenseCopied] = useState(false);

  const config = settings.aiProviders[definition.id];
  const baseUrl = config?.baseUrl ?? '';
  const enabled = config?.enabled === true;
  const detectable = supportsModelDetection(definition) && enabled;
  const found = detected[definition.id];
  const isApple = definition.id === 'apple';

  async function patchProvider(patch: Partial<AppSettings['aiProviders'][string]>) {
    await update({
      aiProviders: {
        ...settings.aiProviders,
        [definition.id]: {
          enabled: config?.enabled,
          baseUrl: config?.baseUrl ?? null,
          extraModels: config?.extraModels ?? [],
          ...patch,
        },
      },
    });

    // Switching a runtime on is the moment the user expects to be told what it
    // is running; without this the row would say "not reachable" about a
    // runtime that is up, until something else happened to re-probe. Settings
    // is read back from the store because the closure's copy predates the
    // write we just made.
    //
    // Only for the checkbox, not the URL field beside it: that one patches on
    // every keystroke, and `http://l` is not an address worth knocking on. The
    // refresh button is how you re-probe after editing it.
    if ('enabled' in patch && supportsModelDetection(definition)) {
      await refreshLocalModels(useSettingsStore.getState().settings, true);
    }
  }

  async function saveKey() {
    const value = key.trim();
    if (!value) return;
    setBusy(true);
    await secrets.set(secretKeyFor(definition.id), value);
    // Clear it out of React state the moment it is stored: there is no reason
    // for the key to sit in a component's memory after the write.
    setKey('');
    await refreshProviders();
    setBusy(false);
    setStatus(t('ai.keySaved'));
  }

  async function toggleLocal(next: boolean) {
    if (!isApple) {
      await patchProvider({ enabled: next });
      return;
    }
    await setAppleEnabled(next);
    await refreshLocalModels(useSettingsStore.getState().settings, true);
  }

  async function retryAppleFm() {
    await useAppleFmStore.getState().ensureRunning();
    await refreshLocalModels(useSettingsStore.getState().settings, true);
  }

  async function removeKey() {
    setBusy(true);
    await secrets.remove(secretKeyFor(definition.id));
    await refreshProviders();
    setBusy(false);
    setStatus('');
  }

  /** A round trip using a model the user has configured for this provider. */
  async function test() {
    setBusy(true);
    setStatus(t('ai.testing'));
    const configuredModel = AI_FEATURES.map(
      (feature) => settings.aiFeatureModels[feature],
    )
      .find((choice) => choice?.providerId === definition.id && choice.model.trim())
      ?.model.trim();
    const model =
      configuredModel ||
      found?.loaded[0] ||
      definition.defaultModel ||
      modelsFor(definition, settings, detected)[0] ||
      '';
    try {
      const provider = await loadProvider({
        available: true,
        definition,
        baseUrl: baseUrlFor(definition, settings),
        model,
      });
      const reasoningEffort = quickReasoningEffort(provider);
      await runAi(
        {
          provider,
          messages: [{ role: 'user', content: 'Reply with the single word: ready' }],
          // Reasoning and "ready" both have to fit in the output budget.
          maxTokens: reasoningEffort ? 1_024 : 16,
          reasoningEffort,
          temperature: 0,
          json: false,
          stream: false,
        },
        { timeoutMs: 30_000 },
      );
      setStatus(t('ai.testOk', { model: modelDisplayName(definition, model) }));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
    setBusy(false);
  }

  const usable = definition.requiresKey
    ? connected
    : isApple
      ? enabled && appleStatus.running
      : enabled;
  // Green rather than accent once it is usable *and* on this machine — the same
  // signal the status pill gives, so the two screens agree about what "local"
  // looks like.
  const local = usable && isLoopbackUrl(baseUrlFor(definition, settings));

  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex min-h-11 w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)]"
      >
        <ChevronRight
          size={13}
          aria-hidden
          className={cn(
            'shrink-0 text-nb-text-3 transition-transform duration-[var(--nb-t-fast)]',
            open && 'rotate-90',
          )}
        />
        <span className="min-w-0 flex-1 truncate text-[13px]">{definition.label}</span>
        {usable ? (
          <span
            title={local ? t('ai.localHint') : undefined}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
              local
                ? 'bg-[color-mix(in_srgb,var(--nb-success)_14%,transparent)] text-[var(--nb-success)]'
                : 'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]',
            )}
          >
            {local ? (
              <HardDrive size={10} aria-hidden />
            ) : (
              <Check size={10} aria-hidden />
            )}
            {local ? t('ai.local') : t('ai.connected')}
          </span>
        ) : enabled && isApple ? (
          <span className="max-w-48 truncate text-[11px] text-nb-text-3">
            {appleFmStatusText(t, applePreflight, appleStatus, applePending, appleError)}
          </span>
        ) : (
          <span className="shrink-0 text-[11px] text-nb-text-3">
            {definition.requiresKey ? t('ai.needsKey') : t('ai.notEnabled')}
          </span>
        )}
      </button>

      {open && (
        <div className="space-y-2.5 px-3.5 pt-0.5 pb-3.5 pl-[37px]">
          {definition.requiresKey ? (
            <div className="flex gap-1.5">
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={key}
                placeholder={connected ? t('ai.keyStored') : t('ai.keyPlaceholder')}
                onChange={(event) => setKey(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void saveKey();
                }}
                aria-label={t('ai.apiKey', { provider: definition.label })}
                className="h-8 min-w-0 flex-1 rounded-nb-xs border border-[var(--nb-control-border)] bg-[var(--nb-control-surface)] px-2 text-[12px]"
              />
              <GlassButton
                size="sm"
                disabled={!key.trim() || busy}
                onClick={() => void saveKey()}
              >
                {t('ai.saveKey')}
              </GlassButton>
              {connected && (
                <GlassButton
                  size="sm"
                  variant="ghost"
                  aria-label={t('ai.removeKey')}
                  disabled={busy}
                  onClick={() => void removeKey()}
                >
                  <Trash2 size={12} />
                </GlassButton>
              )}
            </div>
          ) : (
            <label className="flex items-center gap-2 text-[12px] text-nb-text-2">
              <input
                type="checkbox"
                checked={enabled}
                disabled={isApple && applePending}
                onChange={(event) => void toggleLocal(event.target.checked)}
                className="size-4 accent-[var(--nb-accent)]"
              />
              {isApple ? t('ai.apple.enable') : t('ai.enableLocal')}
            </label>
          )}

          {definition.editableBaseUrl && (
            <label className="block text-[11px] text-nb-text-3">
              {t('ai.baseUrl')}
              <input
                type="url"
                value={baseUrl}
                spellCheck={false}
                placeholder={definition.defaultBaseUrl || 'https://…/v1'}
                onChange={(event) =>
                  void patchProvider({ baseUrl: event.target.value || null })
                }
                className="mt-1 h-8 w-full rounded-nb-xs border border-[var(--nb-control-border)] bg-[var(--nb-control-surface)] px-2 text-[12px] text-nb-text"
              />
            </label>
          )}

          {isApple && !enabled && (
            <p className="text-[11px] leading-relaxed text-nb-text-3">
              {t('ai.apple.hint')}
            </p>
          )}

          {/* What the runtime is actually doing, in the pane where the user
              would otherwise be copying a model id out of another app's window.
              "Not running" is information too — it is the answer to why the AI
              buttons went quiet. */}
          {detectable && !isApple && (
            <div className="flex items-center gap-1.5 text-[11px]">
              {found?.loaded.length ? (
                <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--nb-success)_14%,transparent)] px-1.5 py-0.5 text-[var(--nb-success)]">
                  <HardDrive size={9} aria-hidden />
                  <span className="truncate">
                    {t('ai.loadedModel', { model: found.loaded[0] })}
                  </span>
                </span>
              ) : (
                <span className="text-nb-text-3">
                  {found?.available.length
                    ? t('ai.detectedIdle', { count: found.available.length })
                    : t('ai.notDetected')}
                </span>
              )}
              <button
                type="button"
                aria-label={t('ai.redetect')}
                title={t('ai.redetect')}
                className="grid size-5 shrink-0 place-items-center rounded-full text-nb-text-3 hover:bg-[var(--nb-hover)] hover:text-nb-text-2"
                onClick={() => void refreshLocalModels(settings, true)}
              >
                <RefreshCw size={10} aria-hidden />
              </button>
            </div>
          )}

          {isApple && enabled && (
            <div className="space-y-1.5 text-[11px] leading-relaxed text-nb-text-3">
              <p>
                {appleFmStatusText(
                  t,
                  applePreflight,
                  appleStatus,
                  applePending,
                  appleError,
                )}
              </p>
              {applePreflight?.installed && !applePreflight.licensed && (
                <div className="flex items-center gap-1.5">
                  <Trans
                    i18nKey="ai.apple.licenseCommand"
                    components={{
                      command: (
                        <code className="select-all rounded-nb-xs bg-[var(--nb-control-surface)] px-1 py-0.5 font-mono text-[10px] text-nb-text-2" />
                      ),
                    }}
                  />
                  <button
                    type="button"
                    className="grid size-5 shrink-0 place-items-center rounded-full hover:bg-[var(--nb-hover)] hover:text-nb-text-2"
                    aria-label={t('ai.apple.copyLicense')}
                    title={t('ai.apple.copyLicense')}
                    onClick={() => {
                      void navigator.clipboard.writeText('sudo fm license').then(() => {
                        setLicenseCopied(true);
                        window.setTimeout(() => setLicenseCopied(false), 1_500);
                      });
                    }}
                  >
                    {licenseCopied ? (
                      <Check size={10} aria-hidden />
                    ) : (
                      <Copy size={10} aria-hidden />
                    )}
                  </button>
                </div>
              )}
              <button
                type="button"
                className="inline-flex items-center gap-1 text-nb-text-3 hover:text-nb-text-2"
                onClick={() => void retryAppleFm()}
                disabled={applePending}
              >
                <RefreshCw size={10} aria-hidden />
                {t('ai.apple.retry')}
              </button>
            </div>
          )}

          <div className="flex items-center gap-2">
            <GlassButton
              size="sm"
              variant="ghost"
              disabled={!usable || busy}
              onClick={() => void test()}
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : null}
              {t('ai.testConnection')}
            </GlassButton>
            {definition.keyUrl && (
              <a
                href={definition.keyUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center gap-1 text-[11px] text-nb-text-3 hover:text-nb-text-2"
              >
                {t('ai.getKey')}
                <ExternalLink size={10} aria-hidden />
              </a>
            )}
            {status && (
              <span className="min-w-0 flex-1 truncate text-right text-[11px] text-nb-text-3">
                {status}
              </span>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

function FeatureRow({
  feature,
  settings,
}: {
  feature: AiFeature;
  settings: AppSettings;
}) {
  const { t } = useTranslation();
  const update = useSettingsStore((state) => state.update);
  const configured = useAiStore((state) => state.configuredProviderIds);
  const detected = useAiStore((state) => state.localModels);
  const resolved = resolveFeature(feature, settings, configured, detected);

  const choice = settings.aiFeatureModels[feature];
  const definition = resolved.available ? resolved.definition : null;
  const model = resolved.available ? resolved.model : '';
  const modelName = definition ? modelDisplayName(definition, model) : model;
  // The row is left empty on purpose when detection answered: the placeholder
  // already names the model that will run, and writing it into settings would
  // pin the feature to whatever happened to be loaded this afternoon.
  //
  // "Answered" has to mean the same thing here as in `resolveFeature` — both
  // the row's own model *and* the Default row it inherits from have to be
  // empty, or a typed id that happens to match what is loaded would be shown
  // as detected.
  const typed =
    (choice?.providerId === definition?.id ? choice?.model : undefined)?.trim() ||
    (settings.aiFeatureModels.default?.providerId === definition?.id
      ? settings.aiFeatureModels.default?.model
      : undefined
    )?.trim();
  const fromRuntime = Boolean(
    definition && !typed && detected[definition.id]?.loaded.includes(model),
  );

  function choose(providerId: string, nextModel: string) {
    const target = AI_PROVIDERS.find((provider) => provider.id === providerId);
    const catalogue = target ? target.models : [];
    const previous = settings.aiProviders[providerId];
    const extraModels =
      nextModel && !catalogue.includes(nextModel)
        ? [...new Set([...(previous?.extraModels ?? []), nextModel])]
        : (previous?.extraModels ?? []);

    void update({
      aiFeatureModels: {
        ...settings.aiFeatureModels,
        [feature]: { providerId, model: nextModel },
      },
      aiProviders: {
        ...settings.aiProviders,
        [providerId]: {
          enabled: previous?.enabled,
          baseUrl: previous?.baseUrl ?? null,
          extraModels,
        },
      },
    });
  }

  const listId = `nb-models-${feature}`;
  // The suggestion list follows whichever provider the row is *pointing at* —
  // the one explicitly chosen, or the one resolution fell through to.
  const listed = choice?.providerId
    ? AI_PROVIDERS.find((provider) => provider.id === choice.providerId)
    : definition;

  return (
    <div className="grid min-h-11 grid-cols-[minmax(0,1fr)_minmax(0,150px)_minmax(0,150px)] items-center gap-2 px-3.5 py-1.5">
      <span className="truncate text-[13px]" title={t(`ai.feature_${feature}`)}>
        {t(`ai.feature_${feature}`)}
      </span>
      <GlassSelect
        label={t(`ai.feature_${feature}`)}
        size="sm"
        value={choice?.providerId ?? definition?.id ?? ''}
        onChange={(event) => choose(event.target.value, '')}
      >
        <option value="">{t('ai.useDefault')}</option>
        {AI_PROVIDERS.map((provider) => (
          <option key={provider.id} value={provider.id}>
            {provider.label}
          </option>
        ))}
      </GlassSelect>
      <input
        list={listId}
        spellCheck={false}
        aria-label={t('ai.model')}
        title={fromRuntime ? t('ai.detectedHint', { model: modelName }) : undefined}
        value={choice?.model ?? ''}
        placeholder={modelName || t('ai.modelPlaceholder')}
        onChange={(event) =>
          choose(choice?.providerId ?? definition?.id ?? '', event.target.value)
        }
        disabled={!choice?.providerId && !definition}
        className={cn(
          'h-7 min-w-0 rounded-full border border-[var(--nb-control-border)]',
          'bg-[var(--nb-control-surface)] px-2 text-[12px] disabled:opacity-40',
          // A detected id is a real answer, not the grey nothing a placeholder
          // usually is, so the row stops looking unfilled.
          fromRuntime &&
            'border-[color-mix(in_srgb,var(--nb-success)_40%,var(--nb-control-border))] placeholder:text-[var(--nb-success)]',
        )}
      />
      <datalist id={listId}>
        {listed
          ? modelsFor(listed, settings, detected, feature).map((entry) => (
              <option key={entry} value={entry} />
            ))
          : null}
      </datalist>
    </div>
  );
}
