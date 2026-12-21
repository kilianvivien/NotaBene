/**
 * The recording's presence in the chrome (plan §10.0 item 6).
 *
 * The title bar holds the control: a microphone while idle, and while
 * recording a pill with the elapsed time and a level meter that is also the
 * Stop button. The status bar repeats the fact from every view, and names the
 * note when the student has wandered away from it — anchors only land in the
 * note the recording started in, and that should never be a surprise.
 *
 * The macOS recording indicator in the menu bar is the real guarantee; this is
 * the app agreeing with it.
 */
import { AudioLines, ChevronDown, Mic, Square } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import './recording.css';
import {
  ContextMenu,
  GlassButton,
  GlassIconButton,
  type ContextPoint,
} from '@/components/glass';
import { commandShortcut } from '@/app/shell/useCommandSearch';
import { APP_COMMANDS } from '@/lib/commands/appCommands';
import { recorder } from '@/lib/adapters';
import { runAppCommand } from '@/lib/commands';
import { formatOffset } from '@/lib/recording/anchors';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryAccessStore } from '@/lib/state/libraryAccessStore';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { useDictationStore } from '@/lib/state/dictationStore';

/** Elapsed recording time, ticking once a second while there is one. */
function useElapsed(startedAt: number | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? '' : formatOffset(now - startedAt);
}

function LevelMeter({ dictating = false }: { dictating?: boolean }) {
  const recordedLevel = useRecordingStore((state) => state.level);
  const dictatedLevel = useDictationStore((state) => state.level);
  const level = dictating ? dictatedLevel : recordedLevel;
  // Five bars, lit from the left. Coarse on purpose: this says "it can hear
  // the room", not "here is a VU meter to watch instead of the lecturer".
  const lit = Math.round(level * 5);
  return (
    <span className="nb-level-meter" aria-hidden>
      {[0, 1, 2, 3, 4].map((bar) => (
        <span key={bar} data-lit={bar < lit || undefined} />
      ))}
    </span>
  );
}

/**
 * The title-bar microphone: a click records, at once. Live dictation is the
 * other way to use the microphone, so it sits behind the chevron beside it —
 * a menu that says what each does — rather than behind a five-second hold
 * nobody would find, or wait through.
 */
export function RecordButton() {
  const { t } = useTranslation();
  const status = useRecordingStore((state) => state.status);
  const noteTitle = useRecordingStore((state) => state.noteTitle);
  const openNoteId = useEditorStore((state) => state.note?.id ?? null);
  const readOnly = useLibraryAccessStore((state) => state.status?.readOnly === true);
  const recordedAt = useRecordingStore((state) => state.startedAt);
  const dictationStatus = useDictationStore((state) => state.status);
  const dictatedAt = useDictationStore((state) => state.startedAt);
  const elapsed = useElapsed(dictationStatus !== 'idle' ? dictatedAt : recordedAt);
  const chevron = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<ContextPoint | null>(null);
  const closedAt = useRef(Number.NEGATIVE_INFINITY);
  const enabled = openNoteId !== null && !readOnly;

  // The browser shell cannot record; a button that can only fail is noise.
  if (!recorder.supported()) return null;

  const dictating = dictationStatus !== 'idle';
  const active = dictating || status !== 'idle';
  const shortcut = (id: 'recording.toggle' | 'recording.dictation') =>
    commandShortcut(APP_COMMANDS[id].accelerator) || undefined;

  if (active)
    return (
      <GlassIconButton
        label={
          dictating
            ? t('dictation.stop')
            : t('recording.stopIn', { title: noteTitle || t('noteList.untitled') })
        }
        className="nb-recording-pill w-auto"
        active={dictating || undefined}
        disabled={
          dictationStatus === 'stopping' || status === 'starting' || status === 'stopping'
        }
        onClick={() =>
          void runAppCommand(dictating ? 'recording.dictation' : 'recording.toggle')
        }
      >
        {dictating ? (
          <>
            <span className="nb-recording-dot" aria-hidden />
            <span>{t(`dictation.${dictationStatus}`)}</span>
            {elapsed && <span className="tabular-nums">{elapsed}</span>}
            <LevelMeter dictating />
            <Square size={11} aria-hidden className="fill-current" />
          </>
        ) : status === 'starting' ? (
          <span role="status" aria-live="polite">
            {t('recording.preparing')}
          </span>
        ) : (
          <>
            <span className="nb-recording-dot" aria-hidden />
            <span className="tabular-nums">{elapsed}</span>
            <LevelMeter />
            <Square size={11} aria-hidden className="fill-current" />
          </>
        )}
      </GlassIconButton>
    );

  function openMenu() {
    if (menu) {
      setMenu(null);
      return;
    }
    if (performance.now() - closedAt.current < 300) return;
    const rect = chevron.current?.getBoundingClientRect();
    if (rect) setMenu({ x: rect.right, y: rect.bottom + 6 });
  }

  const recordShortcut = shortcut('recording.toggle');
  return (
    <span className="nb-record-split">
      <GlassIconButton
        label={
          recordShortcut
            ? `${t('recording.startAudio')} (${recordShortcut})`
            : t('recording.startAudio')
        }
        disabled={!enabled}
        onClick={() => void runAppCommand('recording.toggle')}
      >
        <Mic size={16} aria-hidden />
      </GlassIconButton>
      <button
        ref={chevron}
        type="button"
        className="nb-record-split-more"
        aria-label={t('recording.options')}
        title={t('recording.options')}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        disabled={!enabled}
        onClick={openMenu}
      >
        <ChevronDown size={11} aria-hidden />
      </button>
      {menu &&
        // Portalled: the title-bar capsule's backdrop-filter would otherwise
        // become the containing block of the menu's `position: fixed`.
        createPortal(
          <ContextMenu
            point={menu}
            align="end"
            dropdown
            onClose={() => {
              closedAt.current = performance.now();
              setMenu(null);
            }}
            items={[
              {
                id: 'record-audio',
                icon: Mic,
                label: t('recording.startAudio'),
                shortcut: recordShortcut,
                onSelect: () => void runAppCommand('recording.toggle'),
              },
              {
                id: 'live-dictation',
                icon: AudioLines,
                label: t('dictation.start'),
                shortcut: shortcut('recording.dictation'),
                onSelect: () => void runAppCommand('recording.dictation'),
              },
            ]}
            footer={t('dictation.privacy')}
          />,
          document.body,
        )}
    </span>
  );
}

export function RecordingStatus() {
  const { t } = useTranslation();
  const status = useRecordingStore((state) => state.status);
  const noteId = useRecordingStore((state) => state.noteId);
  const noteTitle = useRecordingStore((state) => state.noteTitle);
  const openNoteId = useEditorStore((state) => state.note?.id ?? null);
  const startedAt = useRecordingStore((state) => state.startedAt);
  const dictationStatus = useDictationStore((state) => state.status);
  const elapsed = useElapsed(startedAt);
  if (dictationStatus !== 'idle')
    return (
      <span className="text-[var(--nb-accent)]" role="status">
        {t(`dictation.${dictationStatus}`)} · Voxtral 3.1
      </span>
    );
  if (status !== 'recording' && status !== 'stopping') return null;

  const elsewhere = openNoteId !== noteId;
  // In the recording's own note the transport at the foot of the page says
  // all of this already; the capsule only speaks up from somewhere else.
  if (!elsewhere && status === 'recording') return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[var(--nb-danger)]">
      <span className="nb-recording-dot" aria-hidden />
      <span className="tabular-nums">
        {status === 'stopping'
          ? t('recording.saving')
          : t('recording.status', { time: elapsed })}
      </span>
      {elsewhere && (
        <span className="truncate text-nb-text-3">
          {t('recording.anchorsElsewhere', {
            title: noteTitle || t('noteList.untitled'),
          })}
        </span>
      )}
    </span>
  );
}

/**
 * The transport (2.0, B2 in the mock-ups): a glass capsule at the foot of the
 * note being recorded — the red dot, the clock, the level, and Finish. It
 * replaces the line of explanation that used to sit there; what it said is
 * the capsule's description for VoiceOver and its tooltip.
 */
export function RecordingTransport() {
  const { t } = useTranslation();
  const status = useRecordingStore((state) => state.status);
  const startedAt = useRecordingStore((state) => state.startedAt);
  const elapsed = useElapsed(startedAt);
  const stopping = status === 'stopping';
  return (
    <div className="nb-transport-dock">
      <div
        className="nb-popover nb-transport"
        role="region"
        aria-label={t('recording.transport')}
        aria-description={t('recording.anchorsHint')}
        title={t('recording.anchorsHint')}
      >
        <span className="nb-recording-dot nb-recording-dot-live" aria-hidden />
        <span className="nb-transport-clock" role="timer" aria-live="off">
          {stopping ? t('recording.saving') : elapsed || '0:00'}
        </span>
        <LevelMeter />
        <span className="nb-transport-rule" aria-hidden />
        <GlassButton
          size="sm"
          className="nb-transport-finish"
          disabled={status !== 'recording'}
          onClick={() => void runAppCommand('recording.toggle')}
        >
          <Square size={9} aria-hidden className="fill-current" />
          {t('recording.finish')}
        </GlassButton>
      </div>
    </div>
  );
}
