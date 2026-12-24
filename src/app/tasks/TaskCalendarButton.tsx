import { CalendarDays } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useUiStore } from '@/lib/state/uiStore';

/** Opens the task calendar, for the Tasks list header. In a file of its own so
 * the list does not bring the dialog with it at launch. */
export function TaskCalendarButton() {
  const { t } = useTranslation();
  const setOpen = useUiStore((state) => state.setTaskCalendarOpen);
  return (
    <button
      type="button"
      aria-label={t('tasks.calendarTitle')}
      title={t('tasks.calendarTitle')}
      onClick={() => setOpen(true)}
      className="flex size-7 shrink-0 items-center justify-center rounded-full text-nb-text-2 hover:bg-[var(--nb-hover)] hover:text-nb-text"
    >
      <CalendarDays size={14} aria-hidden />
    </button>
  );
}
