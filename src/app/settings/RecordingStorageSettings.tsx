/**
 * Recordings on disk, by course, and compacting them (plan §6 item 7).
 *
 * A year of lectures at Standard quality is about 5 GB, stored again in every
 * backup. This shows where that space is and offers to re-encode it at
 * Compact quality — on a click, a course at a time or all at once, because a
 * re-encode is lossy and that is the student's decision.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FieldNote,
  FieldRow,
  FieldSection,
  GlassButton,
  ProgressBar,
} from '@/components/glass';
import {
  compactionAvailable,
  compactRecordingsCommand,
  listRecordingsCommand,
  type CompactScope,
} from '@/lib/commands';
import type { RecordingUsage } from '@/lib/schema';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { formatBytes } from '@/lib/utils/formatBytes';

interface Group {
  courseId: string | null;
  name: string;
  count: number;
  bytes: number;
}

export function RecordingStorageSettings() {
  const { t, i18n } = useTranslation();
  const courses = useLibraryStore((state) => state.courses);
  const [rows, setRows] = useState<RecordingUsage[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const running = useRef<AbortController | null>(null);
  const locale = i18n.language === 'fr' ? 'fr' : 'en';
  const size = (bytes: number) => formatBytes(bytes, locale);

  const refresh = useCallback(async () => {
    const result = await listRecordingsCommand();
    setRows(result.ok ? result.value : []);
  }, []);

  useEffect(() => {
    if (compactionAvailable()) void refresh();
  }, [refresh]);

  const groups = useMemo<Group[]>(() => {
    if (!rows) return [];
    // An asset shared by a lecture and its transcript copy is on disk once.
    const seen = new Set<string>();
    const byCourse = new Map<string | null, Group>();
    for (const row of rows) {
      const group = byCourse.get(row.courseId) ?? {
        courseId: row.courseId,
        name:
          courses.find((course) => course.id === row.courseId)?.name ??
          t('recordingStorage.noCourse'),
        count: 0,
        bytes: 0,
      };
      if (!seen.has(row.assetId)) {
        seen.add(row.assetId);
        group.count += 1;
        group.bytes += row.bytes;
      }
      byCourse.set(row.courseId, group);
    }
    return [...byCourse.values()]
      .filter((group) => group.count > 0)
      .sort((a, b) => b.bytes - a.bytes);
  }, [rows, courses, t]);

  if (!compactionAvailable()) return null;

  const total = groups.reduce((sum, group) => sum + group.bytes, 0);
  const count = groups.reduce((sum, group) => sum + group.count, 0);

  async function compact(scope: CompactScope) {
    const controller = new AbortController();
    running.current = controller;
    setMessage('');
    setError('');
    setProgress({ done: 0, total: 0 });
    const result = await compactRecordingsCommand(scope, {
      signal: controller.signal,
      onProgress: (done, totalCount) => setProgress({ done, total: totalCount }),
    });
    running.current = null;
    setProgress(null);
    if (result.ok) {
      const report = result.value;
      const parts = [
        report.compacted > 0
          ? t('recordingStorage.compacted', {
              count: report.compacted,
              saved: size(Math.max(0, report.bytesBefore - report.bytesAfter)),
            })
          : t('recordingStorage.nothingToCompact'),
      ];
      if (report.failed > 0) {
        parts.push(
          t('recordingStorage.someFailed', {
            count: report.failed,
            reason: t(`recordingStorage.error.${report.firstError ?? 'COMPACT_FAILED'}`, {
              defaultValue: t('recordingStorage.error.COMPACT_FAILED'),
            }),
          }),
        );
      }
      if (controller.signal.aborted) parts.push(t('recordingStorage.stoppedPartway'));
      setMessage(parts.join(' '));
    } else if (result.code === 'cancelled') {
      setMessage(t('recordingStorage.stopped'));
    } else {
      setError(result.message);
    }
    await refresh();
  }

  const busy = progress !== null;
  const progressLabel =
    progress && progress.total > 0
      ? t('recordingStorage.progress', { done: progress.done, total: progress.total })
      : t('recordingStorage.preparing');

  return (
    <FieldSection
      anchor="recordingStorage"
      title={t('recordingStorage.section')}
      description={t('recordingStorage.description')}
    >
      {rows === null ? (
        <FieldNote>{t('recordingStorage.measuring')}</FieldNote>
      ) : count === 0 ? (
        <FieldNote>{t('recordingStorage.none')}</FieldNote>
      ) : (
        <>
          <FieldRow
            label={t('recordingStorage.total', { count })}
            hint={size(total)}
            align="end"
          >
            <GlassButton
              size="sm"
              disabled={busy}
              onClick={() => void compact({ kind: 'all' })}
            >
              {t('recordingStorage.compactAll')}
            </GlassButton>
          </FieldRow>
          {groups.map((group) => (
            <FieldRow
              key={group.courseId ?? ''}
              label={group.name}
              hint={t('recordingStorage.groupSize', {
                count: group.count,
                size: size(group.bytes),
              })}
              align="end"
            >
              <GlassButton
                size="sm"
                disabled={busy}
                onClick={() => void compact({ kind: 'course', courseId: group.courseId })}
              >
                {t('recordingStorage.compact')}
              </GlassButton>
            </FieldRow>
          ))}
        </>
      )}
      {busy && (
        <div className="flex items-center gap-3" role="status">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-[12px] text-nb-text-2">{progressLabel}</p>
            <ProgressBar
              label={progressLabel}
              percent={progress.total > 0 ? (progress.done / progress.total) * 100 : 0}
            />
          </div>
          <GlassButton size="sm" onClick={() => running.current?.abort()}>
            {t('backups.stop')}
          </GlassButton>
        </div>
      )}
      {message && <FieldNote>{message}</FieldNote>}
      {error && <FieldNote tone="danger">{error}</FieldNote>}
      <FieldNote>{t('recordingStorage.lossy')}</FieldNote>
    </FieldSection>
  );
}
