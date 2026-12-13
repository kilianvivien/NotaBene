import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FieldNote, GlassButton, GlassSelect } from '@/components/glass';
import {
  applyCalendarFeedCommand,
  calendarFeeds,
  feedChanges,
  refreshCalendarFeedCommand,
  subscribeCalendarCommand,
  unsubscribeCalendarCommand,
  type FeedReview,
} from '@/lib/commands/calendarFeedCommands';
import type { CalendarFeed, CourseMeeting } from '@/lib/schema';
import { useLibraryStore } from '@/lib/state/libraryStore';

function when(meeting: CourseMeeting) {
  const clock = (minutes: number) =>
    [Math.floor(minutes / 60), minutes % 60]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
  return [
    meeting.title,
    meeting.from,
    clock(meeting.start) + '–' + clock(meeting.end),
    meeting.location,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function CalendarFeeds() {
  const { t, i18n } = useTranslation();
  const courses = useLibraryStore((s) => s.courses);
  const [url, setUrl] = useState('');
  const [kind, setKind] = useState<CalendarFeed['kind']>('tasks');
  const [course, setCourse] = useState('');
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<FeedReview | null>(null);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  let feeds: CalendarFeed[];
  try {
    feeds = calendarFeeds();
  } catch {
    return <FieldNote tone="danger">{t('feeds.error')}</FieldNote>;
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setFailed(false);
    setMessage('');
    setReview(null);
    try {
      await action();
    } catch {
      setFailed(true);
      setMessage(t('feeds.error'));
    } finally {
      setBusy(false);
    }
  }
  const changes = review ? feedChanges(review) : [];
  return (
    <section className="flex flex-col gap-2 text-[12px]">
      <h3 className="font-semibold">{t('feeds.heading')}</h3>
      <FieldNote>{t('feeds.privacy')}</FieldNote>
      <input
        type="password"
        autoComplete="off"
        spellCheck={false}
        aria-label={t('feeds.url')}
        placeholder={t('feeds.url')}
        className="glass h-8 rounded-nb-sm px-2"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <GlassSelect
          label={t('feeds.kind')}
          size="sm"
          value={kind}
          onChange={(e) => setKind(e.target.value as CalendarFeed['kind'])}
        >
          <option value="tasks">{t('feeds.tasks')}</option>
          <option value="deadlines">{t('feeds.deadlines')}</option>
          <option value="timetable">{t('feeds.timetable')}</option>
        </GlassSelect>
        <GlassSelect
          label={t('calendar.course')}
          size="sm"
          value={course}
          onChange={(e) => setCourse(e.target.value)}
        >
          <option value="">
            {t(kind === 'tasks' ? 'calendar.noCourse' : 'calendar.course')}
          </option>
          {courses
            .filter((c) => !c.archived)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </GlassSelect>
        <GlassButton
          size="sm"
          disabled={busy || !url.trim() || (kind === 'timetable' && !course)}
          onClick={() =>
            void run(async () => {
              const result = await subscribeCalendarCommand(url, kind, course || null);
              setUrl('');
              setReview(result);
            })
          }
        >
          {t('feeds.subscribe')}
        </GlassButton>
      </div>
      {feeds.map((feed, i) => (
        <div className="flex flex-wrap items-center gap-2" key={feed.id}>
          <span className="flex-1">
            {i + 1}. {t('feeds.' + feed.kind)} ·{' '}
            {courses.find((c) => c.id === feed.courseId)?.name ??
              t(feed.courseId ? 'feeds.missing' : 'calendar.noCourse')}
          </span>
          <GlassButton
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(async () => setReview(await refreshCalendarFeedCommand(feed)))
            }
          >
            {t('feeds.refresh')}
          </GlassButton>
          <GlassButton
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void run(() => unsubscribeCalendarCommand(feed))}
          >
            {t('feeds.remove')}
          </GlassButton>
        </div>
      ))}
      {busy && <FieldNote>{t('feeds.busy')}</FieldNote>}
      {message && <FieldNote tone={failed ? 'danger' : undefined}>{message}</FieldNote>}
      {review && (
        <div className="rounded-nb-sm bg-[var(--nb-hover)] p-2" aria-live="polite">
          <p>
            {t('feeds.review', {
              number: feeds.findIndex((f) => f.id === review.feed.id) + 1,
              count: changes.length,
            })}
          </p>
          <ul className="my-1 max-h-48 overflow-auto">
            {changes.map((change, index) => {
              const previous = review.preview.previous[index];
              const describeTask = (task: { title: string; dueAt: string | null }) =>
                task.title +
                (task.dueAt
                  ? ' · ' + new Date(task.dueAt).toLocaleString(i18n.language)
                  : '');
              return (
                <li key={change.importKey} className="py-1">
                  <strong>{t('feeds.' + change.status)}</strong>{' '}
                  {previous &&
                    change.status === 'changed' &&
                    ('from' in previous ? when(previous) : describeTask(previous)) +
                      ' → '}
                  {'meeting' in change ? when(change.meeting) : describeTask(change)}
                  {'details' in change && change.details && (
                    <p className="whitespace-pre-wrap break-words">{change.details}</p>
                  )}
                </li>
              );
            })}
          </ul>
          {changes.length > 0 && (
            <GlassButton
              size="sm"
              variant="accent"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await applyCalendarFeedCommand(review);
                  if (!result.ok) throw new Error();
                  setMessage(t('feeds.applied'));
                })
              }
            >
              {t('feeds.apply')}
            </GlassButton>
          )}
        </div>
      )}
    </section>
  );
}
