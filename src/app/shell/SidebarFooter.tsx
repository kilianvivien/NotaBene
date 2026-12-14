import { Settings } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { GlassIconButton } from '@/components/glass';
import { runAppCommand } from '@/lib/commands';

/**
 * The foot of the sidebar, where the B mock-ups put Settings once 2.0 dropped
 * the status bar it used to sit in. Through the command router like every
 * other chrome control, so the button, ⌘, and the app menu stay one action.
 */
export function SidebarFooter() {
  const { t } = useTranslation();
  return (
    <div className="flex shrink-0 items-center justify-end px-2 pb-2 pt-1">
      <GlassIconButton
        label={t('settings.title')}
        className="size-7 text-nb-text-3 hover:text-nb-text"
        onClick={() => void runAppCommand('app.settings')}
      >
        <Settings size={15} aria-hidden />
      </GlassIconButton>
    </div>
  );
}
