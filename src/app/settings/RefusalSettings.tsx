/**
 * What NotaBene remembers the student refused, by kind, each one theirs to take
 * back. The memory is `lib/refusals`: on this Mac only, in no backup, sent
 * nowhere.
 */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FieldSection, GlassButton, GlassIconButton } from '@/components/glass';
import { readNoteCommand } from '@/lib/commands';
import { formatOffset } from '@/lib/recording/anchors';
import {
  forgetAllRefusals,
  forgetRefusal,
  listRefusals,
  refusalKey,
  REFUSAL_KINDS,
  type Refusal,
} from '@/lib/refusals/refusals';
import { forgetRespellings } from '@/lib/refusals/respellings';

const notesOf = (refusal: Refusal): string[] =>
  refusal.kind === 'word'
    ? []
    : refusal.kind === 'review'
      ? [refusal.noteId]
      : [refusal.a, refusal.b];

export function RefusalSettings() {
  const { t } = useTranslation();
  const [refusals, setRefusals] = useState(listRefusals);
  const [titles, setTitles] = useState<Record<string, string>>({});

  useEffect(() => {
    let live = true;
    const ids = [...new Set(refusals.flatMap(notesOf))];
    void Promise.all(
      ids.map(async (id) => {
        const note = await readNoteCommand(id);
        return [id, note.ok ? note.value.title || t('noteList.untitled') : ''] as const;
      }),
    ).then((entries) => {
      if (live) setTitles(Object.fromEntries(entries));
    });
    return () => {
      live = false;
    };
  }, [refusals, t]);

  const title = (id: string) => titles[id] || t('refusals.missingNote');
  const label = (refusal: Refusal): string => {
    switch (refusal.kind) {
      case 'link':
      case 'related':
        return `${title(refusal.a)} — ${title(refusal.b)}`;
      case 'review':
        return `${title(refusal.noteId)} · ${formatOffset(refusal.offsetMs)} · ${t(
          `review.kind_${refusal.proposal}`,
        )}`;
      case 'word':
        return `${refusal.heard} → ${refusal.term}`;
    }
  };

  return (
    <FieldSection
      anchor="refusals"
      title={t('refusals.section')}
      description={t('refusals.hint')}
    >
      {!refusals.length ? (
        <p className="mt-1 text-[12px] text-nb-text-3">{t('refusals.empty')}</p>
      ) : (
        <div className="mt-1 flex max-h-72 flex-col gap-3 overflow-y-auto">
          {REFUSAL_KINDS.map((kind) => {
            const rows = refusals.filter((refusal) => refusal.kind === kind);
            if (!rows.length) return null;
            return (
              <div key={kind}>
                <h4 className="text-[11.5px] font-semibold text-nb-text-2">
                  {t(`refusals.kind.${kind}`)}
                </h4>
                <ul>
                  {rows.map((refusal) => (
                    <li
                      key={refusalKey(refusal)}
                      className="flex items-center gap-2 text-[12px]"
                    >
                      <span className="min-w-0 flex-1 truncate" title={label(refusal)}>
                        {label(refusal)}
                      </span>
                      <GlassIconButton
                        label={t('refusals.forget', { item: label(refusal) })}
                        title={t('refusals.forgetHint')}
                        onClick={() => {
                          forgetRefusal(refusal);
                          if (refusal.kind === 'word') forgetRespellings(refusal);
                          setRefusals(listRefusals());
                        }}
                      >
                        <X size={12} aria-hidden />
                      </GlassIconButton>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
      {refusals.length > 0 && (
        <GlassButton
          size="sm"
          className="mt-2"
          onClick={() => {
            forgetAllRefusals();
            forgetRespellings();
            setRefusals([]);
          }}
        >
          {t('refusals.forgetAll')}
        </GlassButton>
      )}
    </FieldSection>
  );
}
