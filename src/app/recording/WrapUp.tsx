/**
 * What a student might do with the lecture that has just ended (plan §4
 * item 5). Three existing commands with this note as their source, offered
 * once in the player. Nothing runs until one is clicked.
 */
import { GalleryVerticalEnd, ListChecks, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { GlassButton, GlassIconButton } from '@/components/glass';
import { useLecturePlaybackStore } from '@/lib/state/lecturePlaybackStore';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { useUiStore } from '@/lib/state/uiStore';

export function WrapUp({ noteId }: { noteId: string }) {
  const { t } = useTranslation();
  const kept = useRecordingStore((state) => state.justKept);
  const dismiss = useRecordingStore((state) => state.dismissWrapUp);
  if (kept?.noteId !== noteId) return null;

  /** The dialogs read the selection before the open note, and the lecture is
   * what this row is about. */
  function open(dialog: 'flashcards' | 'summary') {
    const ui = useUiStore.getState();
    ui.clearMultiSelection();
    if (dialog === 'flashcards') {
      ui.setAiFlashcardsOpen(true);
    } else {
      ui.setAiSources(null);
      ui.setAiSynthesisOpen(true);
    }
  }

  return (
    <div className="nb-wrap-up" role="group" aria-label={t('wrapUp.title')}>
      <span className="mr-auto pl-1.5">{t('wrapUp.title')}</span>
      <GlassButton
        size="sm"
        variant="ghost"
        onClick={() => {
          // The player keeps the recording it was on when a new one arrives.
          useLecturePlaybackStore.getState().select(kept.recordingId);
          useUiStore
            .getState()
            .setReviewTarget({ noteId, attachmentId: kept.recordingId });
        }}
      >
        <ListChecks size={13} aria-hidden />
        {t('wrapUp.review')}
      </GlassButton>
      <GlassButton size="sm" variant="ghost" onClick={() => open('flashcards')}>
        <GalleryVerticalEnd size={13} aria-hidden />
        {t('wrapUp.flashcards')}
      </GlassButton>
      <GlassButton size="sm" variant="ghost" onClick={() => open('summary')}>
        <Sparkles size={13} aria-hidden />
        {t('wrapUp.summary')}
      </GlassButton>
      <GlassIconButton label={t('wrapUp.dismiss')} onClick={dismiss}>
        <X size={12} />
      </GlassIconButton>
    </div>
  );
}
