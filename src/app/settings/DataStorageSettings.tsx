/**
 * Data & Storage.
 *
 * The pane that makes "everything stays on your machine" checkable rather than
 * merely stated. It answers three questions and refuses to answer a fourth:
 * where the data is, how much of it there is, and whether the database is
 * sound. Location changes are copy-and-verify operations; integrity remains
 * report-only.
 *
 * Backups live one tab over. This is what is on the disk right now; that is
 * what NotaBene does about it.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  FolderCog,
  FolderOpen,
  HardDrive,
  Loader2,
  Lock,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  FieldNote,
  FieldRow,
  FieldSection,
  GlassButton,
  GlassSegmentedControl,
} from '@/components/glass';
import {
  library,
  storage,
  type IntegrityReport,
  type StorageSummary,
} from '@/lib/adapters';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { formatBytes } from '@/lib/utils/formatBytes';
import { IMAGE_OPTIMIZATIONS, type ImageOptimization } from '@/lib/images/optimize';
import { relocateLibraryCommand } from '@/lib/commands';
import { useLibraryAccessStore } from '@/lib/state/libraryAccessStore';

/**
 * The bar's parts, in order. Opacity rather than distinct hues: four unrelated
 * colours would read as four categories that mean something, and these are one
 * quantity cut four ways.
 */
const SEGMENTS = [
  { key: 'database', opacity: 1 },
  { key: 'attachments', opacity: 0.74 },
  { key: 'backups', opacity: 0.55 },
  { key: 'models', opacity: 0.38 },
  { key: 'other', opacity: 0.22 },
] as const;

type SegmentKey = (typeof SEGMENTS)[number]['key'];

function partition(summary: StorageSummary): Record<SegmentKey, number> {
  return {
    // The write-ahead log belongs with the database it is a log of. It is
    // broken out in the interface only when it is large enough to explain a
    // number the user would otherwise find surprising.
    database: summary.databaseBytes + summary.walBytes,
    attachments: summary.assetsBytes,
    backups: summary.backupsBytes,
    models: summary.modelsBytes,
    other: summary.settingsBytes + summary.otherBytes,
  };
}

/** Images are most of what makes a library heavy, so the choice sits beside
 * the figure it changes. It applies to images from now on; nothing already
 * stored is rewritten. */
function ImageOptimizationSection() {
  const { t } = useTranslation();
  const value = useSettingsStore((state) => state.settings.imageOptimization);
  const update = useSettingsStore((state) => state.update);
  return (
    <FieldSection anchor="storageImages" title={t('storage.imagesSection')}>
      <FieldRow
        label={t('storage.imageOptimization')}
        hint={t(`storage.imageOptimizationHint_${value}`)}
      >
        <GlassSegmentedControl<ImageOptimization>
          fill
          label={t('storage.imageOptimization')}
          value={value}
          onChange={(imageOptimization) => void update({ imageOptimization })}
          options={IMAGE_OPTIMIZATIONS.map((option) => ({
            value: option,
            label: t(`storage.imageOptimization_${option}`),
          }))}
        />
      </FieldRow>
      <FieldNote>{t('storage.imageOptimizationNote')}</FieldNote>
    </FieldSection>
  );
}

export function DataStorageSettings() {
  const { t } = useTranslation();
  const locale = useSettingsStore((state) => state.settings.locale);
  const lastAssetReclaimedBytes = useSettingsStore(
    (state) => state.settings.lastAssetReclaimedBytes,
  );
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  // Lecture recordings are attachments, so they are inside the attachments
  // figure; this says how much of it is audio, the one kind that runs to tens
  // of megabytes a lecture (plan §10.0 item 7).
  const [audioBytes, setAudioBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [moving, setMoving] = useState(false);
  const [report, setReport] = useState<IntegrityReport | null>(null);
  const [error, setError] = useState('');
  const [moveError, setMoveError] = useState('');
  const access = useLibraryAccessStore((state) => state.status);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setSummary(await storage.summary());
      const assets = await library.listAssets().catch(() => []);
      setAudioBytes(
        assets
          .filter((asset) => asset.mime.startsWith('audio/'))
          .reduce((total, asset) => total + asset.bytes, 0),
      );
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function check() {
    setChecking(true);
    try {
      setReport(await storage.integrityCheck());
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setChecking(false);
    }
  }

  async function changeLocation() {
    setMoving(true);
    setMoveError('');
    const result = await relocateLibraryCommand();
    if (!result.ok) setMoveError(result.message);
    setMoving(false);
  }

  if (loading && !summary) {
    return (
      <p className="flex items-center gap-2 text-[13px] text-nb-text-3">
        <Loader2 size={14} className="animate-spin" aria-hidden />
        {t('storage.measuring')}
      </p>
    );
  }

  // Null means the platform keeps nothing on disk — the browser build holds the
  // library in memory. A pane full of "0 B" would be a claim about storage; the
  // honest answer is that there is none to describe.
  if (!summary) {
    return (
      <div className="space-y-5">
        <FieldNote tone="notice">{t('storage.desktopOnly')}</FieldNote>
        <ImageOptimizationSection />
      </div>
    );
  }

  const parts = partition(summary);
  const { counts } = summary;

  return (
    <div className="space-y-5">
      {access?.readOnly && (
        <div className="flex gap-2.5 rounded-nb-sm border border-[var(--nb-danger)] p-3">
          <Lock
            size={15}
            className="mt-px shrink-0 text-[var(--nb-danger)]"
            aria-hidden
          />
          <div className="min-w-0">
            <p className="text-[13px] font-medium">{t('storage.readOnlyTitle')}</p>
            <p className="mt-1 text-[12px] leading-snug text-nb-text-2">
              {access.newerLibrary
                ? t('storage.newerBody')
                : t('storage.readOnlyBody', {
                    host: access.lockOwner?.host ?? t('storage.anotherMac'),
                  })}
            </p>
          </div>
        </div>
      )}

      {summary.startupProblems.length > 0 && (
        <div className="flex gap-2.5 rounded-nb-sm border border-[var(--nb-danger)] p-3">
          <AlertTriangle
            size={15}
            className="mt-px shrink-0 text-[var(--nb-danger)]"
            aria-hidden
          />
          <div className="min-w-0">
            <p className="text-[13px] font-medium">{t('storage.damagedTitle')}</p>
            <p className="mt-1 text-[12px] leading-snug text-nb-text-2">
              {t('storage.damagedBody')}
            </p>
          </div>
        </div>
      )}

      <FieldSection anchor="storageLocation" title={t('storage.locationSection')}>
        <div className="rounded-nb-sm border border-[var(--nb-divider)] bg-[var(--nb-inset-surface)] p-3">
          <div className="flex items-start gap-3">
            <div className="mt-px flex size-8 shrink-0 items-center justify-center rounded-nb-xs bg-[var(--nb-active)]">
              <HardDrive size={15} className="text-nb-text-2" aria-hidden />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] leading-snug">{t('storage.locationBody')}</p>
              <p className="mt-1.5 break-all font-mono text-[11px] leading-snug text-nb-text-3">
                {summary.libraryDir}
              </p>
              {summary.appDataDir !== summary.libraryDir && (
                <p className="mt-1 text-[11px] leading-snug text-nb-text-3">
                  {t('storage.appDataBody', { path: summary.appDataDir })}
                </p>
              )}
            </div>
            <div className="flex shrink-0 flex-col gap-1.5">
              <GlassButton
                size="sm"
                onClick={() => void storage.reveal(summary.libraryDir)}
              >
                <FolderOpen size={13} aria-hidden />
                {t('storage.reveal')}
              </GlassButton>
              <GlassButton
                size="sm"
                disabled={moving || access?.readOnly}
                onClick={() => void changeLocation()}
              >
                {moving ? (
                  <Loader2 size={13} className="animate-spin" aria-hidden />
                ) : (
                  <FolderCog size={13} aria-hidden />
                )}
                {moving ? t('storage.moving') : t('storage.changeLocation')}
              </GlassButton>
            </div>
          </div>
          <FieldNote tone="notice">{t('storage.syncWarning')}</FieldNote>
          <FieldNote>{t('storage.recordingInProgress')}</FieldNote>
          {moveError && <FieldNote tone="danger">{moveError}</FieldNote>}
        </div>
      </FieldSection>

      <FieldSection anchor="storageSize" title={t('storage.sizeSection')}>
        <p className="text-[22px] font-semibold tabular-nums tracking-[-0.02em]">
          {formatBytes(summary.totalBytes, locale)}
        </p>
        <div
          className="mt-2.5 flex h-2 gap-px overflow-hidden rounded-full bg-[var(--nb-active)]"
          role="img"
          aria-label={t('storage.breakdownLabel')}
        >
          {SEGMENTS.map(({ key, opacity }) =>
            parts[key] > 0 ? (
              <div
                key={key}
                style={{
                  width: `${(parts[key] / Math.max(summary.totalBytes, 1)) * 100}%`,
                  background: 'var(--nb-accent)',
                  opacity,
                }}
              />
            ) : null,
          )}
        </div>
        <ul className="mt-3 grid grid-cols-2 gap-x-5 gap-y-1.5">
          {SEGMENTS.map(({ key, opacity }) => (
            <li key={key} className="flex items-center gap-2 text-[12px]">
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ background: 'var(--nb-accent)', opacity }}
              />
              <span className="min-w-0 flex-1 truncate text-nb-text-2">
                {t(`storage.part_${key}`)}
              </span>
              <span className="shrink-0 tabular-nums text-nb-text-3">
                {formatBytes(parts[key], locale)}
              </span>
            </li>
          ))}
        </ul>
        {audioBytes > 0 && (
          <FieldNote>
            {t('storage.audioNote', { size: formatBytes(audioBytes, locale) })}
          </FieldNote>
        )}
        {summary.modelsBytes > 0 && (
          <FieldNote>
            {t('storage.modelsNote', {
              size: formatBytes(summary.modelsBytes, locale),
            })}
          </FieldNote>
        )}
        {summary.walBytes > 0 && (
          <FieldNote>
            {t('storage.walNote', { size: formatBytes(summary.walBytes, locale) })}
          </FieldNote>
        )}
        {lastAssetReclaimedBytes > 0 && (
          <FieldNote>
            {t('storage.lastReclaimed', {
              size: formatBytes(lastAssetReclaimedBytes, locale),
            })}
          </FieldNote>
        )}
      </FieldSection>

      <ImageOptimizationSection />

      <FieldSection anchor="storageContents" title={t('storage.contentsSection')}>
        <ul className="grid grid-cols-3 gap-3">
          {(
            [
              ['courses', counts.courses],
              ['notes', counts.notes],
              ['attachments', counts.attachments],
              ['versions', counts.snapshots],
              ['tags', counts.tags],
              ['trashed', counts.trashedNotes],
            ] as const
          ).map(([key, value]) => (
            <li
              key={key}
              className="rounded-nb-sm bg-[var(--nb-inset-surface)] px-3 py-2"
            >
              <p className="text-[17px] font-semibold tabular-nums leading-tight">
                {value.toLocaleString(locale)}
              </p>
              <p className="mt-0.5 text-[11px] text-nb-text-3">
                {t(`storage.count_${key}`)}
              </p>
            </li>
          ))}
        </ul>
      </FieldSection>

      <FieldSection
        anchor="storageIntegrity"
        title={t('storage.integritySection')}
        description={t('storage.integrityHint')}
      >
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <GlassButton size="sm" disabled={checking} onClick={() => void check()}>
            {checking && <Loader2 size={13} className="animate-spin" aria-hidden />}
            {t('storage.checkNow')}
          </GlassButton>
          {report?.ok && (
            <span className="flex items-center gap-1.5 text-[12px] text-[var(--nb-success)]">
              <Check size={13} aria-hidden />
              {t('storage.integrityOk')}
            </span>
          )}
        </div>
        {report && !report.ok && (
          <ul className="mt-2.5 space-y-1 rounded-nb-sm border border-[var(--nb-danger)] p-2.5">
            {report.problems.map((problem) => (
              <li key={problem} className="font-mono text-[11px] leading-snug break-all">
                {problem}
              </li>
            ))}
          </ul>
        )}
        {error && <FieldNote tone="danger">{error}</FieldNote>}
      </FieldSection>

      <div className="border-t border-[var(--nb-divider)] pt-3">
        <FieldNote>{t('storage.neverStored')}</FieldNote>
      </div>
    </div>
  );
}
