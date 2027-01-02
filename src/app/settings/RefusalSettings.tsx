/**
 * What the student refused, by kind, with a way to take each one back.
 *
 * The memory holds ids, so titles are read from the library when the pane
 * opens. A note that is gone is said to be gone: its entry is still there.
 */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FieldNote, FieldSection, GlassButton } from '@/components/glass';
import { library } from '@/lib/adapters';
import { formatOffset } from '@/lib/recording/anchors';
import {
  REFUSAL_KINDS,
  forgetAllRefusals,
  forgetRefusal,
  listRefusals,
  type Refusal,
} from '@/lib/refusals/refusals';
import { useLibraryStore } from '@/lib/state/libraryStore';

const noteIds = (refusal: Refusal): string[] =>
  refusal.kind === 'link' || refusal.kind === 'related'
    ? [refusal.entry.a, refusal.entry.b]
    : refusal.kind === 'review'
      ? [refusal.entry.noteId]
      : [];

export function RefusalSettings() {
  const { t } = useTranslation();
  const [refusals, setRefusals] = useState(listRefusals);
  const [titles, setTitles] = useState<ReadonlyMap<string, string | null> | null>(null);
  const [cleared, setCleared] = useState(false);
  const courses = useLibraryStore((state) => state.courses);

  useEffect(() => {
    let active = true;
    const ids = [...new Set(listRefusals().flatMap(noteIds))];
    void Promise.all(
      ids.map(async (id) => {
        const note = await library.getNote(id).catch(() => null);
        return [id, note ? note.title.trim() : null] as const;
      }),
    ).then((found) => {
      if (active) setTitles(new Map(found));
    });
    return () => {
      active = false;
    };
  }, []);

  const title = (id: string) => {
    const found = titles?.get(id);
    return found === null ? t('refusals.noteGone') : found || t('noteList.untitled');
  };
  const place = (scope: string) =>
    scope === 'library'
      ? t('refusals.noCourse')
      : (courses.find((course) => course.id === scope)?.name ?? t('refusals.courseGone'));

  function describe(refusal: Refusal): string {
    switch (refusal.kind) {
      case 'link':
      case 'related':
        return t('refusals.pair', {
          a: title(refusal.entry.a),
          b: title(refusal.entry.b),
        });
      case 'review':
        return t('refusals.point', {
          kind: t(`review.kind_${refusal.entry.point}`),
          time: formatOffset(refusal.entry.offsetMs),
          title: title(refusal.entry.noteId),
        });
      case 'spelling':
      case 'fix':
        return t('refusals.words', {
          heard: refusal.entry.heard,
          term: refusal.entry.term,
          course: place(refusal.entry.scope),
        });
      case 'completion':
        return t('refusals.word', {
          word: refusal.entry.key,
          course: place(refusal.entry.scope),
        });
    }
  }

  return (
    <FieldSection
      anchor="refusals"
      title={t('refusals.title')}
      description={t('refusals.description')}
    >
      {refusals.length === 0 && <FieldNote>{t('refusals.none')}</FieldNote>}
      {titles &&
        REFUSAL_KINDS.map((kind) => {
          const rows = refusals.filter((refusal) => refusal.kind === kind);
          if (!rows.length) return null;
          return (
            <details key={kind} className="py-1.5 text-[12.5px]">
              <summary className="cursor-default">
                {t(`refusals.kind_${kind}`)}{' '}
                <span className="tabular-nums text-nb-text-3">{rows.length}</span>
              </summary>
              <ul className="mt-1 max-h-56 overflow-y-auto">
                {rows.map((refusal) => {
                  const label = describe(refusal);
                  return (
                    <li key={refusal.id} className="flex items-center gap-2 py-1 pl-3">
                      <span className="min-w-0 flex-1 break-words text-nb-text-2">
                        {label}
                      </span>
                      <button
                        type="button"
                        className="grid size-6 shrink-0 place-items-center rounded-full text-nb-text-3 hover:bg-[var(--nb-hover)]"
                        aria-label={t('refusals.forgetOne', { what: label })}
                        title={t('refusals.forget')}
                        onClick={() => {
                          forgetRefusal(refusal);
                          setRefusals(listRefusals());
                        }}
                      >
                        <X size={12} aria-hidden />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </details>
          );
        })}
      <FieldNote>{t('refusals.counts')}</FieldNote>
      <div className="mt-2">
        {/* Always there: the counts can be forgotten with nothing listed. */}
        <GlassButton
          size="sm"
          disabled={cleared && refusals.length === 0}
          onClick={() => {
            forgetAllRefusals();
            setRefusals([]);
            setCleared(true);
          }}
        >
          {t(
            cleared && refusals.length === 0
              ? 'refusals.forgotten'
              : 'refusals.forgetAll',
          )}
        </GlassButton>
      </div>
    </FieldSection>
  );
}
