/**
 * What an undo did, said the same way whichever agent's work it took back:
 * first what it put back, then what it left and why.
 */
import { useTranslation } from 'react-i18next';
import type { AgentKept, AgentRestored } from '@/lib/schema';

const ORDER = [
  'notes',
  'archivedNotes',
  'tasks',
  'trashedTasks',
  'tags',
  'deletedTags',
  'deletedSections',
  'deletedCourses',
] as const satisfies (keyof AgentRestored)[];

export function UndoReport({
  restored,
  kept,
}: {
  /** Unknown for an undo made before it was counted. */
  restored?: AgentRestored | null;
  kept: AgentKept[];
}) {
  const { t } = useTranslation();
  const done = ORDER.filter((kind) => restored?.[kind]);
  return (
    <div className="text-[12px] leading-snug text-nb-text-2">
      <p className="font-medium">
        {t(
          done.length
            ? 'agent.undone.title'
            : restored
              ? 'agent.undone.nothing'
              : 'agent.status_undone',
        )}
      </p>
      {done.length > 0 && (
        <ul className="mt-0.5 space-y-0.5">
          {done.map((kind) => (
            <li key={kind}>{t(`agent.undone.${kind}`, { count: restored![kind] })}</li>
          ))}
        </ul>
      )}
      {kept.length > 0 && (
        <>
          <p className="mt-1.5 font-medium">{t('agent.undoKept.title')}</p>
          <ul className="mt-0.5 space-y-0.5">
            {kept.map((entry) => (
              <li key={`${entry.kind}:${entry.id}`}>
                {t(`agent.undoKept.${entry.why}`, {
                  name: entry.name || t('noteList.untitled'),
                })}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
