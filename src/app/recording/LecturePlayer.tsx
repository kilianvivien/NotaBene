/**
 * The lecture player, docked at the foot of a note that has audio (plan §10.0
 * item 5).
 *
 * One row, pinned while the note scrolls: play, back and forward ten seconds,
 * where it is, and — for a note recorded more than once — which recording.
 * Every audio attachment counts, not only recordings made here: a lecture the
 * student recorded on their phone and dropped in is exactly as worth
 * scrubbing, it simply has no anchors.
 *
 * Removing a recording removes the attachment and nothing else. The note keeps
 * its words and its anchors, which fall silent without audio to point at.
 */
import {
  AudioLines,
  Download,
  FileSearch,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import './recording.css';
import {
  ContextMenu,
  GlassIconButton,
  type ContextMenuEntry,
  type ContextPoint,
} from '@/components/glass';
import { dialog, library } from '@/lib/adapters';
import { attachmentPreviewKind } from '@/lib/attachments/previewSupport';
import {
  deleteAttachmentCommand,
  findTranscriptCommand,
  saveAttachmentCommand,
} from '@/lib/commands';
import { formatOffset } from '@/lib/recording/anchors';
import { useAttachmentStore } from '@/lib/state/attachmentStore';
import { SKIP_MS, useLecturePlaybackStore } from '@/lib/state/lecturePlaybackStore';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { useUiStore } from '@/lib/state/uiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useTranscriptionStore } from '@/lib/state/transcriptionStore';
import { openTranscriptAt } from './openTranscriptAt';
import { TranscribeControl } from './TranscribeControl';
import { ReviewControl } from './ReviewControl';
import { WrapUp } from './WrapUp';
import { LiveTranscriptStrip } from './LiveTranscriptStrip';
import { RecordingTransport } from './RecordingControls';
import { isTranscriptNote } from '@/lib/review/lecture';

export function LecturePlayer({
  noteId,
  readOnly,
}: {
  noteId: string;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const revision = useAttachmentStore((state) => state.revision);
  const playback = useLecturePlaybackStore();
  // The recording being made in this note is not playable until it is kept.
  const recordingHere = useRecordingStore(
    (state) => state.status !== 'idle' && state.noteId === noteId,
  );

  useEffect(() => {
    let cancelled = false;
    void library
      .listAttachments(noteId)
      .then((attachments) => {
        if (cancelled) return;
        const audio = attachments
          .filter((attachment) => attachmentPreviewKind(attachment.name, '') === 'audio')
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
        useLecturePlaybackStore.getState().setRecordings(noteId, audio);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [noteId, revision]);

  // The transcript of the chosen recording, if one exists — found again
  // whenever a transcription finishes or the attachments change.
  const currentAssetId = playback.recordings.find(
    (recording) => recording.id === playback.currentId,
  )?.assetId;
  const finished = useTranscriptionStore((state) => state.status === 'done');
  const noteTitle = useEditorStore((state) =>
    state.note?.id === noteId ? state.note.title : '',
  );
  // A transcript is the other half of a comparison, not a thing to review.
  const reviewable = useEditorStore(
    (state) => state.note?.id === noteId && !isTranscriptNote(state.note.doc),
  );
  const moreButton = useRef<HTMLButtonElement>(null);
  const [more, setMore] = useState<ContextPoint | null>(null);
  const moreClosedAt = useRef(Number.NEGATIVE_INFINITY);
  const [transcript, setTranscript] = useState<{
    noteId: string;
    attachmentId: string;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    setTranscript(null);
    if (!currentAssetId) return;
    void findTranscriptCommand(noteId, currentAssetId).then((found) => {
      if (!cancelled) setTranscript(found);
    });
    return () => {
      cancelled = true;
    };
  }, [noteId, currentAssetId, revision, finished]);

  // Leaving the note stops its lecture; a note you are not looking at should
  // not be talking.
  useEffect(() => () => useLecturePlaybackStore.getState().reset(), [noteId]);

  if (playback.noteId !== noteId || !playback.recordings.length) {
    return (
      <>
        <LiveTranscriptStrip noteId={noteId} />
        {recordingHere && <RecordingTransport />}
      </>
    );
  }

  const current = playback.recordings.find(
    (recording) => recording.id === playback.currentId,
  );
  const position = formatOffset(playback.positionMs);
  const duration =
    playback.durationMs === null ? null : formatOffset(playback.durationMs);

  /** A copy on disk — to send to a classmate, or keep outside the library. */
  async function save() {
    if (!current) return;
    const outcome = await saveAttachmentCommand(current);
    const notice = useUiStore.getState().showStatusNotice;
    if (outcome.ok) {
      notice(
        outcome.value
          ? t('editor.attachmentSavedAt', { path: outcome.value })
          : t('editor.attachmentSaved'),
      );
    } else if (outcome.code !== 'not_supported') {
      notice(outcome.message);
    }
  }

  async function remove() {
    if (!current) return;
    const confirmed = await dialog.confirm(
      t('recording.removeConfirm', { name: current.name }),
      { title: t('recording.removeTitle'), danger: true },
    );
    if (!confirmed) return;
    await deleteAttachmentCommand(current.id);
  }

  // A second recording in a note that already has one: the transport takes
  // the player's place until it is kept, as the player cannot play it yet.
  if (recordingHere) {
    return (
      <>
        <LiveTranscriptStrip noteId={noteId} />
        <RecordingTransport />
      </>
    );
  }

  return (
    <>
      <LiveTranscriptStrip noteId={noteId} />
      <div className="nb-lecture-player-dock">
        <div
          className="nb-lecture-player nb-popover"
          role="region"
          aria-label={t('recording.player')}
        >
          {!readOnly && reviewable && <WrapUp noteId={noteId} />}
          <button
            type="button"
            className="nb-lecture-play"
            aria-label={playback.playing ? t('recording.pause') : t('recording.play')}
            title={playback.playing ? t('recording.pause') : t('recording.play')}
            onClick={() => void playback.toggle()}
            disabled={playback.loading}
          >
            {playback.playing ? (
              <Pause size={14} className="fill-current" aria-hidden />
            ) : (
              <Play size={14} className="translate-x-px fill-current" aria-hidden />
            )}
          </button>
          <GlassIconButton
            label={t('recording.back', { seconds: SKIP_MS / 1000 })}
            onClick={() => void playback.skip(-SKIP_MS)}
          >
            <RotateCcw size={14} />
          </GlassIconButton>
          <GlassIconButton
            label={t('recording.forward', { seconds: SKIP_MS / 1000 })}
            onClick={() => void playback.skip(SKIP_MS)}
          >
            <RotateCw size={14} />
          </GlassIconButton>

          <span className="nb-lecture-time" aria-live="off">
            {playback.loading ? t('recording.loading') : position}
          </span>
          <input
            type="range"
            className="nb-lecture-scrubber"
            min={0}
            max={playback.durationMs ?? Math.max(playback.positionMs, 1)}
            step={1000}
            value={playback.positionMs}
            disabled={playback.durationMs === null}
            aria-label={t('recording.position')}
            aria-valuetext={duration ? `${position} / ${duration}` : position}
            title={current?.name}
            onChange={(event) => void playback.seek(Number(event.target.value))}
          />
          {!playback.loading && duration && (
            <span className="nb-lecture-time nb-lecture-duration" aria-hidden>
              {duration}
            </span>
          )}

          {playback.error && (
            <span
              role="status"
              className="nb-lecture-error"
              title={t(`recording.playError.${playback.error}`)}
            >
              {t(`recording.playError.${playback.error}`)}
            </span>
          )}

          <span className="nb-lecture-rule" aria-hidden />

          {transcript && (
            <GlassIconButton
              label={t('recording.openTranscript')}
              onClick={() => void openTranscriptAt(transcript, playback.positionMs)}
            >
              <FileSearch size={14} />
            </GlassIconButton>
          )}
          {!readOnly && current && (
            <TranscribeControl
              noteId={noteId}
              noteTitle={noteTitle}
              attachmentId={current.id}
            />
          )}
          {!readOnly && current && reviewable && (
            <ReviewControl noteId={noteId} noteTitle={noteTitle} recording={current} />
          )}
          <GlassIconButton
            ref={moreButton}
            label={t('recording.more')}
            aria-haspopup="menu"
            aria-expanded={more !== null}
            onClick={() => {
              if (more) {
                setMore(null);
                return;
              }
              if (performance.now() - moreClosedAt.current < 300) return;
              const rect = moreButton.current?.getBoundingClientRect();
              // Opens upwards: the player sits at the foot of the window.
              if (rect) setMore({ x: rect.right, y: rect.top - 6 });
            }}
          >
            <MoreHorizontal size={15} />
          </GlassIconButton>
          {more &&
            createPortal(
              <ContextMenu
                point={more}
                align="end"
                above
                header={current?.name}
                onClose={() => {
                  moreClosedAt.current = performance.now();
                  setMore(null);
                }}
                items={[
                  ...(playback.recordings.length > 1
                    ? [
                        {
                          id: 'recordings',
                          icon: AudioLines,
                          label: t('recording.choose'),
                          submenu: playback.recordings.map((recording) => ({
                            id: `recording-${recording.id}`,
                            label: recording.name,
                            selected: recording.id === playback.currentId,
                            onSelect: () => playback.select(recording.id),
                          })),
                        } satisfies ContextMenuEntry,
                        null,
                      ]
                    : []),
                  {
                    id: 'save',
                    icon: Download,
                    label: t('recording.save'),
                    onSelect: () => void save(),
                  },
                  ...(!readOnly
                    ? [
                        null,
                        {
                          id: 'remove',
                          icon: Trash2,
                          label: t('recording.remove'),
                          danger: true,
                          onSelect: () => void remove(),
                        } satisfies ContextMenuEntry,
                      ]
                    : []),
                ]}
              />,
              document.body,
            )}
        </div>
      </div>
    </>
  );
}
