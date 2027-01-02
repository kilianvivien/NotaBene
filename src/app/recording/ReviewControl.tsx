/**
 * The lecture review's button and popover, beside Transcribe (plan §4 item 4).
 *
 * The popover asks the one thing worth asking — what to look for — and names
 * the model that will read the lecture. Results go to the inspector's Review
 * tab, where nothing is written until it is accepted. Like transcription, it
 * stays out of the way: a popover here, never a dialog.
 */
import { CircleAlert, ListChecks, Square, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassButton, GlassIconButton } from '@/components/glass';
import { AiStatusPill } from '@/app/ai/AiStatusPill';
import { useAiAvailability } from '@/app/ai/useAiAvailability';
import { asr } from '@/lib/adapters';
import { REVIEW_KINDS } from '@/lib/ai';
import { findLectureTranscriptCommand } from '@/lib/commands';
import type { Attachment } from '@/lib/schema';
import { useEditorStore } from '@/lib/state/editorStore';
import { useReviewStore } from '@/lib/state/reviewStore';
import { useTranscriptionStore } from '@/lib/state/transcriptionStore';
import { noteUnits } from '@/lib/review/lecture';
import { useSlidesStore } from '@/lib/state/slidesStore';
import { useUiStore } from '@/lib/state/uiStore';
import { reviewErrorMessage } from './reviewErrorMessage';

export function ReviewControl({
  noteId,
  noteTitle,
  recording,
}: {
  noteId: string;
  noteTitle: string;
  recording: Attachment;
}) {
  const { t } = useTranslation();
  const job = useReviewStore();
  const target = useUiStore((state) => state.reviewTarget);
  const setTarget = useUiStore((state) => state.setReviewTarget);
  const transcribed = useTranscriptionStore((state) => state.status === 'done');
  const popover = useRef<HTMLDivElement>(null);
  const open = target?.noteId === noteId && target.attachmentId === recording.id;
  const { available } = useAiAvailability('review', open);
  /** `null` while looking. */
  const [hasTranscript, setHasTranscript] = useState<boolean | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setHasTranscript(null);
    void (async () => {
      await useEditorStore.getState().flush();
      const note = useEditorStore.getState().note;
      const found =
        note?.id === noteId ? await findLectureTranscriptCommand(note, recording) : null;
      if (!cancelled) setHasTranscript(Boolean(found));
    })().catch(() => {
      if (!cancelled) setHasTranscript(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, noteId, recording, transcribed]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!popover.current?.contains(event.target as Node)) setTarget(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTarget(null);
    };
    // Next tick, so the click that opened it does not close it.
    const timer = window.setTimeout(() => {
      window.addEventListener('pointerdown', onPointer);
    });
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, setTarget]);

  // Leaving the note closes it: the flag would otherwise keep the app thinking
  // an overlay is up with nothing on screen.
  useEffect(
    () => () => {
      if (useUiStore.getState().reviewTarget?.noteId === noteId) setTarget(null);
    },
    [noteId, setTarget],
  );

  useEffect(() => {
    if (open && hasTranscript !== null) {
      popover.current?.querySelector<HTMLElement>('footer button')?.focus();
    }
  }, [open, hasTranscript]);

  // Said before anything is sent: a deck is not part of the note.
  const decks = useSlidesStore((state) => (state.noteId === noteId ? state.decks : null));
  const doc = useEditorStore((state) =>
    open && state.note?.id === noteId ? state.note.doc : null,
  );
  const withSlides =
    !!doc &&
    noteUnits(doc).some(
      ({ slide }) => slide && decks?.some((deck) => deck.id === slide.attachmentId),
    );

  const mine = job.noteId === noteId && job.attachmentId === recording.id;
  const running = job.status === 'running';

  if (mine && running) {
    const percent = job.total ? Math.round((job.done / job.total) * 100) : 0;
    const label = job.total ? t('review.progress', { percent }) : t('review.starting');
    return (
      <span
        className="nb-transcribe-status"
        role="status"
        aria-label={label}
        title={label}
      >
        <span className="nb-transcribe-bar" aria-hidden>
          <span style={{ width: `${Math.max(percent, 4)}%` }} />
        </span>
        <span className="tabular-nums text-nb-text-3" aria-hidden>
          {percent}%
        </span>
        <GlassIconButton label={t('review.cancel')} onClick={() => job.cancel()}>
          <Square size={11} />
        </GlassIconButton>
      </span>
    );
  }

  const failure =
    mine && job.status === 'failed' && job.failure
      ? reviewErrorMessage(job.failure, t)
      : null;
  if (failure && !open) {
    return (
      <span
        className="nb-transcribe-status text-[var(--nb-danger)]"
        role="alert"
        title={failure}
      >
        <button
          type="button"
          className="nb-transcribe-link nb-danger"
          onClick={() => setTarget({ noteId, attachmentId: recording.id })}
        >
          <CircleAlert size={12} aria-hidden />
          {t('review.failedShort')}
        </button>
        <GlassIconButton label={t('review.dismiss')} onClick={() => job.dismiss()}>
          <X size={11} />
        </GlassIconButton>
      </span>
    );
  }

  // A review waiting for an answer: the button becomes the way back to it.
  if (mine && job.status === 'ready' && job.review && !open) {
    // A number beside the glyph; the sentence is in its name. Spelled out, it
    // pushed the player's own buttons off a narrow page.
    const count = job.review.proposals.length;
    const label =
      count || job.receipt ? t('review.ready', { count }) : t('review.readyNone');
    return (
      <span className="nb-transcribe-status" role="status">
        <button
          type="button"
          className="nb-transcribe-link tabular-nums"
          aria-label={label}
          title={label}
          onClick={() => useUiStore.getState().setInspectorTab('review')}
        >
          <ListChecks size={14} aria-hidden />
          {count || ''}
        </button>
      </span>
    );
  }

  function run() {
    setTarget(null);
    // Once, with the first rows that land, or at the end with none. Only if the
    // student is still here: results do not change what they are looking at
    // somewhere else.
    let shown = false;
    const show = () => {
      const state = useReviewStore.getState();
      const ready = state.status === 'ready' || state.review?.proposals.length;
      if (shown || !ready || state.noteId !== noteId) return;
      shown = true;
      if (useEditorStore.getState().note?.id === noteId) {
        useUiStore.getState().setInspectorTab('review');
      }
    };
    const unsubscribe = useReviewStore.subscribe(show);
    void job.start(noteId, recording.id, noteTitle).then(() => {
      unsubscribe();
      show();
    });
  }

  const toggle = (kind: (typeof REVIEW_KINDS)[number]) =>
    job.setKinds(
      job.kinds.includes(kind)
        ? job.kinds.filter((entry) => entry !== kind)
        : [...job.kinds, kind],
    );

  return (
    <span className="relative flex shrink-0">
      <GlassIconButton
        label={
          running
            ? t('review.busyElsewhere', {
                title: job.noteTitle || t('noteList.untitled'),
              })
            : t('review.open')
        }
        disabled={running || job.busy}
        onClick={() => setTarget(open ? null : { noteId, attachmentId: recording.id })}
      >
        <ListChecks size={14} />
      </GlassIconButton>
      {open && (
        <div
          ref={popover}
          className="nb-popover nb-transcribe-popover nb-review-popover"
          role="dialog"
          aria-labelledby="nb-review-title"
        >
          <header className="nb-transcribe-header">
            <span id="nb-review-title">{t('review.title')}</span>
            {hasTranscript && (
              <AiStatusPill feature="review" modelOnly onLeave={() => setTarget(null)} />
            )}
          </header>
          {hasTranscript === null ? (
            <p className="nb-review-body" role="status">
              {t('review.checking')}
            </p>
          ) : !hasTranscript ? (
            <>
              <p className="nb-review-body">
                {asr.supported()
                  ? t('review.needsTranscript')
                  : t('review.needsTranscriptHere')}
              </p>
              {asr.supported() && (
                <footer className="nb-transcribe-footer">
                  <GlassButton
                    size="sm"
                    variant="accent"
                    className="w-full justify-center"
                    onClick={() => {
                      setTarget(null);
                      useUiStore
                        .getState()
                        .setTranscribeTarget({ noteId, attachmentId: recording.id });
                    }}
                  >
                    {t('review.transcribeFirst')}
                  </GlassButton>
                </footer>
              )}
            </>
          ) : (
            <>
              <fieldset className="nb-review-kinds">
                <legend className="sr-only">{t('review.kindsQuestion')}</legend>
                {REVIEW_KINDS.map((kind) => (
                  <label key={kind}>
                    <input
                      type="checkbox"
                      checked={job.kinds.includes(kind)}
                      onChange={() => toggle(kind)}
                    />
                    <span>
                      {t(`review.kind_${kind}`)}
                      <small>{t(`review.kindHint_${kind}`)}</small>
                    </span>
                  </label>
                ))}
              </fieldset>
              <footer className="nb-transcribe-footer">
                {withSlides && (
                  <p className="nb-transcribe-where">{t('review.slidesSent')}</p>
                )}
                {failure && <p className="nb-transcribe-where nb-danger">{failure}</p>}
                <GlassButton
                  size="sm"
                  variant="accent"
                  className="w-full justify-center"
                  disabled={!available || !job.kinds.length}
                  onClick={run}
                >
                  {t('review.start')}
                </GlassButton>
              </footer>
            </>
          )}
        </div>
      )}
    </span>
  );
}
