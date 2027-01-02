/**
 * Under the results: what search by meaning cannot find yet, and why. Says
 * nothing once every note is read, which is the usual case.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { searchModels, type SearchModelStatus } from '@/lib/adapters';
import { searchProblem } from '@/lib/search/problem';

const REFRESH_MS = 3_000;

export function SearchReading() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<SearchModelStatus | null>(null);

  useEffect(() => {
    if (!searchModels) return;
    const models = searchModels;
    let live = true;
    const refresh = () =>
      models
        .status()
        .then((next) => live && setStatus(next))
        .catch(() => {});
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  if (!status) return null;
  const { problem, read, total } = status;
  if (!problem && read >= total) return null;
  return (
    <p
      role="status"
      className="border-t border-nb-hairline px-3 py-2 text-[11.5px] leading-snug text-nb-text-2"
    >
      {problem
        ? `${t(`searchModel.problem.${searchProblem(problem)}`)} ${t(
            read > 0 ? 'searchModel.partly' : 'searchModel.wordsOnly',
          )}`
        : t('searchModel.reading', { read, total })}
    </p>
  );
}
