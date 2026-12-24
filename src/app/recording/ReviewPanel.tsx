/**
 * The inspector's Review tab: what the recording holds that the notes do not
 * (plan §4 item 4). One row per proposal, grouped by kind, in lecture order.
 *
 * Accept and Skip only decide; the button at the foot writes everything
 * accepted at once, as one version of the note with one Undo.
 */
import { Check, Loader2, LocateFixed, Play, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import './recording.css';
import { GlassButton, GlassIconButton } from '@/components/glass';
import { formatTaskDate } from '@/app/tasks/taskLabels';
import { revealBlock } from '@/editor/commandBridge';
import { REVIEW_KINDS, type ReviewProposal } from '@/lib/ai';
import { formatOffset } from '@/lib/recording/anchors';
import { findUnit, noteUnits } from '@/lib/review/lecture';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLecturePlaybackStore } from '@/lib/state/lecturePlaybackStore';
import { useUiStore } from '@/lib/state/uiStore';
import { useReviewStore } from '@/lib/state/reviewStore';
import { cn } from '@/lib/utils/cn';
import { openTranscriptAt } from './openTranscriptAt';
import { reviewErrorMessage } from './reviewErrorMessage';

/** Where a row's words would go, or were said. */
async function show(proposal: ReviewProposal): Promise<boolean> {
  const { review } = useReviewStore.getState();
  const note = useEditorStore.getState().note;
  if (!review || !note) return false;
  if (proposal.kind === 'missed') {
    if (!proposal.after) return true;
    const unit = findUnit(noteUnits(note.doc), proposal.after);
    return unit ? revealBlock(unit.anchor ? { anchor: unit.anchor } : unit) : false;
  }
  if (review.transcript.noteId === note.id) {
    return revealBlock({
      anchor: {
        recordingId: review.transcript.recordingId,
        offsetMs: proposal.offsetMs,
      },
      last: true,
    });
  }
  await openTranscriptAt(
    {
      noteId: review.transcript.noteId,
      attachmentId: review.transcript.recordingId,
    },
    proposal.offsetMs,
  );
  return true;
}

export function ReviewPanel({ readOnly }: { readOnly: boolean }) {
  const { t } = useTranslation();
  const job = useReviewStore();
  const { review, decisions, receipt } = job;

  if (job.status === 'running') {
    return (
      <div className="flex flex-col gap-4 text-[12px]">
        <div className="flex items-center gap-2 text-nb-text-3">
          <Loader2
            size={13}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden
          />
          <span role="status">
            {job.total
              ? t('review.progress', {
                  percent: Math.round((job.done / job.total) * 100),
                })
              : t('review.starting')}
          </span>
          <GlassButton
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => job.cancel()}
          >
            {t('review.cancel')}
          </GlassButton>
        </div>
        {/* To read while the rest is found; answered once it is all there. */}
        {REVIEW_KINDS.map((kind) => {
          const rows = review?.proposals.filter((entry) => entry.kind === kind);
          if (!rows?.length) return null;
          return (
            <section key={kind} className="flex flex-col gap-1.5">
              <h3 className="text-[12px] font-semibold text-nb-text-2">
                {t(`review.kind_${kind}`)} · {rows.length}
              </h3>
              <ul className="flex flex-col gap-1.5">
                {rows.map((proposal) => (
                  <ReviewRow key={proposal.id} proposal={proposal} readOnly />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    );
  }
  if (!review) {
    return (
      <p className="text-[12px] text-[var(--nb-danger)]" role="alert">
        {job.failure ? reviewErrorMessage(job.failure, t) : t('review.failed')}
      </p>
    );
  }

  // Through the popover: what to look for, and which model reads it, are
  // asked again rather than assumed.
  function again() {
    const { noteId, attachmentId } = job;
    if (!noteId || !attachmentId) return;
    useLecturePlaybackStore.getState().select(attachmentId);
    useUiStore.getState().setReviewTarget({ noteId, attachmentId });
  }

  const accepted = review.proposals.filter(
    ({ id }) => decisions[id] === 'accepted',
  ).length;

  return (
    <div className="flex flex-col gap-4 text-[12px]">
      {review.unreadable > 0 && (
        <p className="text-nb-text-2">
          {t('review.unreadable', { count: review.unreadable, total: review.windows })}
        </p>
      )}
      {review.slidesUnread > 0 && (
        <p className="text-nb-text-2">
          {t('review.slidesUnread', { count: review.slidesUnread })}
        </p>
      )}
      {review.refused > 0 && (
        <p className="text-nb-text-2">{t('review.refused', { count: review.refused })}</p>
      )}
      {!review.proposals.length && (
        <p className="text-nb-text-3">
          {receipt || job.undone ? t('review.allDone') : t('review.empty')}
        </p>
      )}

      {REVIEW_KINDS.map((kind) => {
        const rows = review.proposals.filter((proposal) => proposal.kind === kind);
        if (!rows.length) return null;
        const undecided = rows.some(({ id }) => !decisions[id]);
        return (
          <section key={kind} className="flex flex-col gap-1.5">
            <header className="flex items-center justify-between gap-2">
              <h3 className="text-[12px] font-semibold text-nb-text-2">
                {t(`review.kind_${kind}`)} · {rows.length}
              </h3>
              {!readOnly && undecided && (
                <button
                  type="button"
                  className="nb-transcribe-link text-[11px]"
                  aria-label={`${t('review.acceptAll')} — ${t(`review.kind_${kind}`)}`}
                  disabled={job.busy}
                  onClick={() => job.acceptAll(kind)}
                >
                  {t('review.acceptAll')}
                </button>
              )}
            </header>
            <ul className="flex flex-col gap-1.5">
              {rows.map((proposal) => (
                <ReviewRow key={proposal.id} proposal={proposal} readOnly={readOnly} />
              ))}
            </ul>
          </section>
        );
      })}

      {job.failure && (
        <p className="text-[var(--nb-danger)]" role="alert">
          {reviewErrorMessage(job.failure, t)}
        </p>
      )}
      {receipt && (
        <div className="flex flex-col gap-1.5" role="status">
          <div className="flex items-center justify-between gap-2">
            <span>{t('review.applied', { count: receipt.applied.length })}</span>
            {receipt.applied.length > 0 && (
              <GlassButton
                size="sm"
                variant="ghost"
                disabled={job.busy || readOnly}
                onClick={() => void job.undo()}
              >
                <RotateCcw size={12} aria-hidden />
                {t('review.undo')}
              </GlassButton>
            )}
          </div>
          {receipt.skipped.length > 0 && (
            <p className="text-nb-text-2">
              {t('review.skippedNote', { count: receipt.skipped.length })}
            </p>
          )}
        </div>
      )}
      {job.undone && (
        <p className="text-nb-text-2" role="status">
          {t('review.undone')}
        </p>
      )}
      {!readOnly && review.proposals.length > 0 && (
        <GlassButton
          size="sm"
          variant="accent"
          disabled={!accepted || job.busy}
          onClick={() => void job.apply()}
        >
          {job.busy
            ? t('review.applying')
            : accepted
              ? t('review.apply', { count: accepted })
              : t('review.applyNone')}
        </GlassButton>
      )}
      <div className="flex justify-between">
        <GlassButton
          size="sm"
          variant="ghost"
          disabled={job.busy || readOnly}
          onClick={again}
        >
          {t('review.again')}
        </GlassButton>
        <GlassButton
          size="sm"
          variant="ghost"
          disabled={job.busy}
          onClick={() => job.dismiss()}
        >
          {t('review.dismiss')}
        </GlassButton>
      </div>
    </div>
  );
}

function ReviewRow({
  proposal,
  readOnly,
}: {
  proposal: ReviewProposal;
  readOnly: boolean;
}) {
  const { t, i18n } = useTranslation();
  const decision = useReviewStore((state) => state.decisions[proposal.id]);
  const decide = useReviewStore((state) => state.decide);
  const busy = useReviewStore((state) => state.busy);
  const recordingId = useReviewStore((state) => state.review?.recordingId ?? '');
  const playable = useLecturePlaybackStore((state) =>
    state.recordings.some((recording) => recording.id === recordingId),
  );
  const [gone, setGone] = useState(false);
  const text =
    proposal.kind === 'missed'
      ? proposal.text
      : proposal.kind === 'stressed'
        ? `“${proposal.quote}”`
        : proposal.title;
  const time = formatOffset(proposal.offsetMs);

  return (
    <li
      className={cn('nb-review-row', decision === 'skipped' && 'nb-review-skipped')}
      data-decision={decision}
    >
      <p>{text}</p>
      {proposal.kind === 'task' && (
        <p className="text-[11px] text-nb-text-3">
          {proposal.reading && `${t('review.reading')} · `}
          {proposal.dueAt
            ? t('review.due', { date: formatTaskDate(proposal.dueAt, i18n.language) })
            : t('review.noDue')}
          <q className="mt-1 block">{proposal.excerpt}</q>
        </p>
      )}
      {gone && (
        <p className="text-[11px] text-nb-text-2" role="status">
          {t('review.showGone')}
        </p>
      )}
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="nb-transcribe-link tabular-nums disabled:opacity-40"
          aria-label={t('review.playFrom', { time })}
          title={t('review.playFrom', { time })}
          disabled={!playable}
          onClick={() =>
            void useLecturePlaybackStore
              .getState()
              .playAnchor({ recordingId, offsetMs: proposal.offsetMs })
          }
        >
          <Play size={11} aria-hidden />
          {time}
        </button>
        {!(proposal.kind === 'missed' && !proposal.after) && (
          <GlassIconButton
            label={t('review.show')}
            onClick={() => void show(proposal).then((found) => setGone(!found))}
          >
            <LocateFixed size={12} />
          </GlassIconButton>
        )}
        {!readOnly && (
          <span className="ml-auto flex items-center gap-1">
            <GlassIconButton
              label={`${t('review.accept')} — ${text}`}
              title={t('review.accept')}
              active={decision === 'accepted'}
              disabled={busy}
              onClick={() =>
                decide(proposal.id, decision === 'accepted' ? null : 'accepted')
              }
            >
              <Check size={13} />
            </GlassIconButton>
            <GlassIconButton
              label={`${t('review.skip')} — ${text}`}
              title={t('review.skip')}
              active={decision === 'skipped'}
              disabled={busy}
              onClick={() =>
                decide(proposal.id, decision === 'skipped' ? null : 'skipped')
              }
            >
              <X size={13} />
            </GlassIconButton>
          </span>
        )}
      </div>
    </li>
  );
}
