/** Offers a word fixed several times in transcripts to the course's terms. */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import {
  acceptTermOfferCommand,
  declineTermOfferCommand,
} from '@/lib/commands/transcriptEditCommands';
import { useTermOfferStore } from '@/lib/state/termOfferStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useUiStore } from '@/lib/state/uiStore';

export function TermOfferNotice({ noteId }: { noteId: string }) {
  const { t } = useTranslation();
  const offer = useTermOfferStore((state) => state.offer);
  const course = useLibraryStore((state) =>
    state.courses.find((entry) => entry.id === offer?.courseId),
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!offer || offer.noteId !== noteId || !course) return null;

  const add = async () => {
    setBusy(true);
    setFailed(false);
    const result = await acceptTermOfferCommand(offer);
    setBusy(false);
    if (result.ok) {
      useUiStore
        .getState()
        .showStatusNotice(t('vocabulary.added', { term: result.value.term }));
    } else setFailed(true);
  };

  return (
    <div
      className="absolute inset-x-0 bottom-4 z-10 mx-auto flex w-fit max-w-[95%] items-center gap-3 rounded-2xl bg-[var(--nb-surface)] px-3 py-2 text-[12px] text-nb-text shadow-md ring-1 ring-[var(--nb-divider)]"
      // The caret stays in the note.
      onMouseDown={(event) => event.preventDefault()}
    >
      <span role="status" className="min-w-0 break-words">
        {failed
          ? t('vocabulary.saveFailed')
          : t('refusals.termOffer', { term: offer.term, course: course.name })}
      </span>
      <button
        type="button"
        className="shrink-0 font-medium text-[var(--nb-accent)]"
        disabled={busy}
        onClick={() => void add()}
      >
        {t('refusals.termAdd')}
      </button>
      <button
        type="button"
        aria-label={t('refusals.termDecline')}
        title={t('refusals.termDecline')}
        disabled={busy}
        onClick={() => declineTermOfferCommand(offer)}
      >
        <X size={14} />
      </button>
    </div>
  );
}
