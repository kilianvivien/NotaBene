/**
 * Live text while a lecture is recorded (1.6, off by default), docked above
 * the lecture player.
 *
 * Read-only on purpose: the student is typing their own notes, and nothing
 * here may take the caret. Lines are buttons only so that, once the recording
 * is kept, a line plays from where it was said; pressing one never moves
 * focus out of the editor. Final lines are in the text colour, the words
 * still being decided are muted. When live text stops, the strip says so —
 * the recording itself carries on.
 */
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassIconButton, GlassScrollArea } from '@/components/glass';
import { formatOffset } from '@/lib/recording/anchors';
import { useLecturePlaybackStore } from '@/lib/state/lecturePlaybackStore';
import { useLiveTranscriptStore } from '@/lib/state/liveTranscriptStore';

/** Lines shown while collapsed. */
const RECENT = 3;

export function LiveTranscriptStrip({ noteId }: { noteId: string }) {
  const { t } = useTranslation();
  const live = useLiveTranscriptStore();
  const playable = useLecturePlaybackStore(
    (state) =>
      state.noteId === noteId &&
      state.recordings.some((recording) => recording.id === live.recordingId),
  );
  const [expanded, setExpanded] = useState(false);
  if (live.status === 'off' || live.noteId !== noteId) return null;

  const lines = expanded ? live.finals : live.finals.slice(-RECENT);
  const status =
    live.status === 'failed'
      ? t('liveTranscript.stopped', {
          reason: t([
            `liveTranscript.failure.${live.failure}`,
            'liveTranscript.failure.other',
          ]),
        })
      : live.status === 'starting'
        ? t('liveTranscript.starting')
        : live.status === 'finishing'
          ? t('liveTranscript.finishing')
          : !live.finals.length && !live.volatile
            ? t('liveTranscript.listening')
            : null;

  function play(startSeconds: number) {
    if (!playable || !live.recordingId) return;
    void useLecturePlaybackStore.getState().playAnchor({
      recordingId: live.recordingId,
      offsetMs: Math.round(startSeconds * 1000),
    });
  }

  const body = (
    <ol className="nb-live-lines" aria-live="off">
      {lines.map((line, index) => (
        <li key={`${line.start}-${index}`}>
          <button
            type="button"
            className="nb-live-line"
            // Never take the caret from the note being typed.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => play(line.start)}
            aria-disabled={!playable}
            title={
              playable ? t('liveTranscript.playFrom') : t('liveTranscript.playLater')
            }
          >
            <span className="nb-live-time">{formatOffset(line.start * 1000)}</span>
            <span>{line.text}</span>
          </button>
        </li>
      ))}
      {live.volatile && (
        <li className="nb-live-volatile" aria-hidden>
          {live.volatile}
        </li>
      )}
    </ol>
  );

  return (
    <section
      className="nb-live-strip"
      aria-label={t('liveTranscript.label')}
      data-state={live.status}
    >
      <div className="nb-live-header">
        <span className="nb-live-title">{t('liveTranscript.label')}</span>
        {status && (
          <span className="nb-live-status" role="status">
            {status}
          </span>
        )}
        {live.finals.length > RECENT && (
          <GlassIconButton
            label={expanded ? t('liveTranscript.collapse') : t('liveTranscript.expand')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </GlassIconButton>
        )}
      </div>
      {expanded ? (
        <GlassScrollArea className="nb-live-scroll">{body}</GlassScrollArea>
      ) : (
        <div className="nb-live-recent">{body}</div>
      )}
    </section>
  );
}
