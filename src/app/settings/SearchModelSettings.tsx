/**
 * Which model reads the notes for search by meaning. Choosing a card changes
 * nothing when it would download something or send the notes away: that takes
 * the button under it, next to the sentence that says what will happen.
 */
import { Cloud, HardDrive, Laptop } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChoiceGroup, FieldNote, FieldSection, GlassButton } from '@/components/glass';
import { searchModels, type SearchModel, type SearchModelStatus } from '@/lib/adapters';
import {
  chooseSearchModelCommand,
  downloadSearchModelCommand,
} from '@/lib/commands/searchModelCommands';
import { searchProblem } from '@/lib/search/problem';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { formatBytes } from '@/lib/utils/formatBytes';

const FAILURES = ['network', 'no_space', 'disk', 'verification'];
const REFRESH_MS = 1_500;

export function SearchModelSettings() {
  const { t } = useTranslation();
  const locale = useSettingsStore((state) => state.settings.locale);
  const active = useSettingsStore((state) => state.settings.searchModel);
  const [picked, setPicked] = useState<SearchModel | null>(null);
  const [status, setStatus] = useState<SearchModelStatus | null>(null);
  const [removeFailed, setRemoveFailed] = useState(false);
  const [newer, setNewer] = useState<'asking' | 'failed' | null>(null);
  const shown = picked ?? active;
  const step = useRef<HTMLDivElement>(null);

  // The button that makes the choice real is under the cards, often out of view.
  useEffect(() => {
    if (picked) step.current?.scrollIntoView?.({ block: 'nearest' });
  }, [picked]);

  async function refresh() {
    setStatus((await searchModels?.status().catch(() => null)) ?? null);
  }

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  // The download can end while another card is open, or after a reopening.
  useEffect(() => setPicked(null), [active]);

  if (!searchModels) return null;
  const size = formatBytes(status?.downloadSize ?? 135_429_554, locale);

  async function choose(model: SearchModel) {
    setPicked(null);
    await chooseSearchModelCommand(model);
    await refresh();
  }

  function pick(model: SearchModel) {
    setRemoveFailed(false);
    if (model === active) return setPicked(null);
    if (model === 'apple' || (model === 'e5' && status?.installed)) {
      return void choose(model);
    }
    setPicked(model);
  }

  async function download() {
    const finished = downloadSearchModelCommand().catch(() => undefined);
    await refresh();
    await finished;
    await refresh();
  }

  async function getNewer() {
    setNewer('asking');
    const got = await searchModels?.getApple().then(
      () => true,
      () => false,
    );
    setNewer(got ? null : 'failed');
    await refresh();
  }

  async function remove() {
    await searchModels
      ?.remove()
      .then(() => setRemoveFailed(false))
      .catch(() => setRemoveFailed(true));
    await refresh();
  }

  const fetching = status?.downloading === true;
  const missing = status !== null && !status.installed;
  const failure = status?.downloadFailure;

  return (
    <FieldSection
      anchor="searchModel"
      title={t('searchModel.title')}
      description={t('searchModel.hint')}
    >
      <ChoiceGroup<SearchModel>
        label={t('searchModel.title')}
        value={shown}
        columns={1}
        onChange={pick}
        options={[
          {
            value: 'apple',
            icon: Laptop,
            title: t('searchModel.apple'),
            description: t('searchModel.appleHint'),
          },
          {
            value: 'e5',
            icon: HardDrive,
            title: t('searchModel.e5'),
            description: t('searchModel.e5Hint', { size }),
          },
          {
            value: 'mistral',
            icon: Cloud,
            title: t('searchModel.mistral'),
            description: t('searchModel.mistralHint'),
          },
        ]}
      />

      {picked && (
        <p className="mt-2 text-[12px] text-nb-text-2">
          {t('searchModel.still', { model: t(`searchModel.${active}`) })}
        </p>
      )}
      {shown === 'e5' && (fetching || missing) && (
        <div ref={step} className="mt-2">
          <FieldNote>{t('searchModel.downloadNote')}</FieldNote>
          {failure && !fetching && (
            <div role="alert" className="mt-2">
              <FieldNote tone="notice">
                {t(
                  `searchModel.failure.${FAILURES.includes(failure) ? failure : 'network'}`,
                )}
              </FieldNote>
            </div>
          )}
          <div className="mt-2 flex items-center justify-end gap-2">
            {fetching && status ? (
              <>
                <span className="text-[12px] tabular-nums text-nb-text-2">
                  {t('searchModel.downloading', {
                    done: formatBytes(status.downloaded, locale),
                    size,
                  })}
                </span>
                <GlassButton
                  size="sm"
                  onClick={() => void searchModels?.cancelDownload()}
                >
                  {t('searchModel.cancel')}
                </GlassButton>
              </>
            ) : (
              <GlassButton size="sm" variant="accent" onClick={() => void download()}>
                {t('searchModel.download')}
              </GlassButton>
            )}
          </div>
        </div>
      )}

      {picked === 'mistral' && (
        <div ref={step} className="mt-2">
          <FieldNote tone="notice">{t('searchModel.mistralNote')}</FieldNote>
          <div className="mt-2 flex justify-end">
            <GlassButton
              size="sm"
              variant="accent"
              onClick={() => void choose('mistral')}
            >
              {t('searchModel.mistralUse')}
            </GlassButton>
          </div>
        </div>
      )}

      {shown === active && status?.active === active && (
        <Reading status={status} onRetry={() => void choose(active)} />
      )}
      {shown === 'apple' && status?.older && (
        <div className="mt-2">
          <FieldNote>{t('searchModel.olderNote')}</FieldNote>
          <div className="mt-2 flex items-center justify-end gap-2">
            {newer === 'failed' && (
              <span role="alert" className="text-[12px] text-nb-text-2">
                {t('searchModel.olderFailed')}
              </span>
            )}
            <GlassButton
              size="sm"
              disabled={newer === 'asking'}
              onClick={() => void getNewer()}
            >
              {t(newer === 'asking' ? 'searchModel.olderAsking' : 'searchModel.olderGet')}
            </GlassButton>
          </div>
        </div>
      )}

      {active !== 'e5' && status?.installed && (
        <div className="mt-2">
          <GlassButton size="sm" variant="ghost" onClick={() => void remove()}>
            {t('searchModel.remove', { size })}
          </GlassButton>
          {removeFailed && (
            <p role="alert" className="mt-1 text-[12px] text-nb-text-2">
              {t('searchModel.removeFailed')}
            </p>
          )}
        </div>
      )}
    </FieldSection>
  );
}

/** What search by meaning can and cannot do right now. */
function Reading({ status, onRetry }: { status: SearchModelStatus; onRetry(): void }) {
  const { t } = useTranslation();
  const { problem, read, total, unusable } = status;
  if (problem) {
    const known = searchProblem(problem);
    return (
      <div role="status" className="mt-2">
        <FieldNote tone="notice">
          {t(`searchModel.problem.${known}`)}{' '}
          {t(read > 0 ? 'searchModel.partly' : 'searchModel.wordsOnly')}
        </FieldNote>
        {/* A missing download has its own button just above. */}
        {known !== 'read_only' && known !== 'not_downloaded' && (
          <div className="mt-2 flex justify-end">
            <GlassButton size="sm" onClick={onRetry}>
              {t('searchModel.retry')}
            </GlassButton>
          </div>
        )}
      </div>
    );
  }
  return (
    <p role="status" className="mt-2 text-[12px] tabular-nums text-nb-text-2">
      {read >= total
        ? t('searchModel.ready', { count: total })
        : read === 0
          ? t('searchModel.starting')
          : t('searchModel.reading', { read, total })}
      {read >= total &&
        unusable > 0 &&
        ` ${t('searchModel.unusable', { count: unusable })}`}
    </p>
  );
}
