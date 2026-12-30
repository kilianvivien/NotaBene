/**
 * What surrounds the app in the web demo: a strip saying that nothing is kept,
 * and, below the desktop window's own minimum width, a notice in place of a
 * layout that would be cut off.
 */
import { Download } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useWindowWidth } from '@/app/shell/useWindowWidth';
import { DOWNLOAD_URL } from '@/lib/platform/demo';
import './demo.css';

/** The desktop window's minimum (`tauri.conf.json`). */
const MIN_WIDTH = 900;

export function DemoFrame({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const narrow = useWindowWidth() < MIN_WIDTH;
  // A phone never starts the app; a window made narrow later keeps it mounted
  // underneath, so widening it again returns to the same place.
  const [started, setStarted] = useState(!narrow);
  if (!narrow && !started) setStarted(true);

  return (
    <div className="nb-demo">
      {started && (
        <div className="nb-demo-frame" inert={narrow}>
          <aside className="nb-demo-strip" aria-label={t('demo.label')}>
            <p>
              <strong>{t('demo.label')}</strong> {t('demo.notice')}
            </p>
            <DownloadLink />
          </aside>
          <div className="nb-demo-app">{children}</div>
        </div>
      )}
      {narrow && (
        <main className="nb-demo-narrow">
          <img src="/icon-192.png" alt="" width={72} height={72} />
          <h1>{t('demo.narrowTitle')}</h1>
          <p>{t('demo.narrowBody')}</p>
          <DownloadLink />
        </main>
      )}
    </div>
  );
}

function DownloadLink() {
  const { t } = useTranslation();
  return (
    <a
      className="nb-demo-download"
      href={DOWNLOAD_URL}
      target="_blank"
      rel="noopener noreferrer"
    >
      <Download size={12} aria-hidden />
      {t('demo.download')}
    </a>
  );
}
