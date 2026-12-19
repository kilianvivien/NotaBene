import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { externalLinks } from '@/lib/adapters';
import type { WebEvidence } from '@/lib/schema/webSearch';

export function WebToggle({
  active,
  toggle,
  disabled,
}: {
  active: boolean;
  toggle(): void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={toggle}
      title={t('ai.webHint')}
      aria-label={t('ai.webTitle')}
      className="rounded-full px-1.5 py-1 text-[11px] font-medium text-nb-text-3 hover:bg-[var(--nb-hover)] aria-pressed:bg-[var(--nb-accent-soft)] aria-pressed:text-[var(--nb-accent)] disabled:opacity-50"
    >
      Web
    </button>
  );
}

export function WebSources({ sources }: { sources: WebEvidence['sources'] }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  return (
    <section className="mt-2 min-w-0 text-[11.5px]">
      <h4 className="font-medium text-nb-text-2">{t('ai.webSources')}</h4>
      <ol>
        {sources.map(({ url, title }, i) => (
          <li key={url}>
            <button
              type="button"
              title={url}
              className="block w-full truncate py-0.5 text-left text-[var(--nb-accent)] hover:underline"
              onClick={() => {
                setFailed(false);
                void externalLinks.open(url).catch(() => setFailed(true));
              }}
            >
              [{i + 1}] {new URL(url).hostname} · {title}
            </button>
          </li>
        ))}
      </ol>
      {failed && <p role="alert">{t('error.openExternalLink')}</p>}
    </section>
  );
}
