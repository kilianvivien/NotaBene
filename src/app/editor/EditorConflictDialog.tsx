import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, GlassButton } from '@/components/glass';
import { useEditorStore } from '@/lib/state/editorStore';

export function EditorConflictDialog() {
  const { t } = useTranslation();
  const conflict = useEditorStore((state) => state.conflict);
  const resolve = useEditorStore((state) => state.resolveConflict);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function choose(choice: 'mine' | 'theirs') {
    setBusy(true);
    setFailed(false);
    try {
      await resolve(choice);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={conflict !== null}
      onClose={() => {}}
      title={t('editorConflict.title')}
      description={t('editorConflict.description')}
      footer={
        <>
          <GlassButton disabled={busy} onClick={() => void choose('theirs')}>
            {t('editorConflict.takeTheirs')}
          </GlassButton>
          <GlassButton
            variant="accent"
            disabled={busy}
            onClick={() => void choose('mine')}
          >
            {t('editorConflict.keepMine')}
          </GlassButton>
        </>
      }
    >
      <p className="text-[12px] text-nb-text-2">{t('editorConflict.body')}</p>
      {failed && <p role="alert">{t('editorConflict.retry')}</p>}
    </Dialog>
  );
}
