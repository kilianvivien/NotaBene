import { Bot, Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useUiStore } from '@/lib/state/uiStore';
import { docStats } from '@/lib/notes/docText';
import { useLibraryAccessStore } from '@/lib/state/libraryAccessStore';
import { writingProgress } from '@/lib/longForm/outline';
import { RecordingStatus } from '@/app/recording/RecordingControls';
import { TranscriptionStatus } from '@/app/recording/TranscriptionStatus';
import { UpdateStatus } from './UpdateStatus';

/**
 * What the app has to say, and only while it has something to say.
 *
 * 2.0 has no status bar, as the B mock-ups had none: a band of counters along
 * the foot of the window is not something a Tahoe app draws. The note's own
 * figures live in the inspector. What remains is a small glass capsule in the
 * corner of the page that is there only while something needs the student —
 * a recording or a transcription running, a note that could not be saved, a
 * read-only library, the agent at work, an update, a writing target, a notice.
 * At rest it is not drawn at all (`:empty` in globals.css).
 *
 * The save state is still announced on every change: it is what replaces a
 * Save button. It is read out from a visually hidden live region, and shown
 * only when it has gone wrong.
 *
 * In concentration mode the capsule withdraws with the rest of the chrome and
 * comes back when the pointer reaches for it, which keeps it the right home
 * for the session counters.
 */
export function StatusBar() {
  const { t } = useTranslation();
  const note = useEditorStore((state) => state.note);
  const saveState = useEditorStore((state) => state.saveState);
  // An MCP client working through the bridge, or the in-app agent working in
  // the inspector: in a side panel a run can be a scrolled-away tab, and this
  // is where the app says something is touching the notes.
  const mcpBusy = useUiStore((state) => state.agentBusy);
  const inAppAgentBusy = useAiStore((state) => state.running) === 'agent';
  const agentBusy = mcpBusy || inAppAgentBusy;
  const focusMode = useUiStore((state) => state.focusMode);
  const session = useUiStore((state) => state.focusSession);
  const access = useLibraryAccessStore((state) => state.status);
  const notice = useUiStore((state) => state.statusNotice);

  // The centre column shows a task there, and the open note's counts beside
  // it would describe something that is not on screen.
  const showingTask = useUiStore(
    (state) =>
      state.view.kind === 'tasks' ||
      (state.view.kind === 'trash' && state.trashTab === 'tasks'),
  );
  const shownNote = showingTask ? null : note;
  const stats = focusMode && session && shownNote ? docStats(shownNote.doc) : null;
  const target = shownNote ? writingProgress(shownNote.doc) : null;
  const elapsed = useElapsed(focusMode ? (session?.startedAt ?? null) : null);

  return (
    <>
      <span aria-live="polite" className="sr-only">
        {t(`save.${saveState}`)}
      </span>
      {/* Each child renders nothing when it has nothing to say, so the
          capsule is `:empty` at rest and globals.css does not draw it. */}
      <div
        role="status"
        aria-label={t('statusCapsule.label')}
        className="nb-popover nb-status-capsule"
      >
        {saveState === 'error' && (
          <span className="text-[var(--nb-danger)]">{t('save.error')}</span>
        )}
        {notice && <span className="truncate text-nb-text-2">{notice}</span>}
        {stats && session && (
          <span className="flex items-center gap-3 font-nb-mono text-nb-text-2">
            <span>
              {t('editor.sessionWords', {
                count: Math.max(0, stats.words - session.startWords),
              })}
            </span>
            <span>{t('editor.sessionTime', { time: elapsed })}</span>
          </span>
        )}
        {target && (
          <span
            className="flex items-center gap-1.5 tabular-nums text-nb-text-2"
            title={t(`longForm.${target.source}Progress`)}
          >
            <span>
              {t('longForm.progress', { words: target.words, target: target.target })}
            </span>
            <span className="h-1 w-14 overflow-hidden rounded-full bg-[var(--nb-active)]">
              <span
                className="block h-full rounded-full bg-[var(--nb-accent)]"
                style={{
                  width: `${Math.min(100, (target.words / target.target) * 100)}%`,
                }}
              />
            </span>
          </span>
        )}
        <RecordingStatus />
        <TranscriptionStatus />
        {access?.readOnly && (
          <span
            className="flex items-center gap-1.5 text-[var(--nb-danger)]"
            title={
              access.newerLibrary
                ? t('storage.newerBody')
                : t('storage.readOnlyOwner', {
                    host: access.lockOwner?.host ?? t('storage.anotherMac'),
                  })
            }
          >
            <Lock size={12} aria-hidden />
            {t(access.newerLibrary ? 'storage.newerStatus' : 'storage.readOnlyStatus')}
          </span>
        )}
        {agentBusy && (
          <span className="flex items-center gap-1.5 text-[var(--nb-accent)]">
            <Bot size={12} />
            {t('mcp.agentWorking')}
          </span>
        )}
        <UpdateStatus />
      </div>
    </>
  );
}

/**
 * `mm:ss` since `startedAt`, ticking once a second, or an empty string when
 * there is no sitting. The interval only exists while concentration mode does —
 * a clock running behind a hidden bar for the life of the app is a heartbeat
 * nobody asked for.
 */
function useElapsed(startedAt: number | null): string {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  if (startedAt === null) return '';
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
