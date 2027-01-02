/**
 * The conversations with the student's own agent that are kept on this Mac.
 * It takes the place of the conversation, as the list of an app's documents
 * does: pick one to read it, and nothing starts until something is said.
 */
import { ChevronLeft, MessagesSquare, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassButton, StateMessage } from '@/components/glass';
import { deleteAcpChatCommand, listAcpChatsCommand } from '@/lib/commands/acpCommands';
import type { AcpSavedChat } from '@/lib/schema/acp';
import { cn } from '@/lib/utils/cn';

export function OwnAgentChats({
  engine,
  name,
  current,
  errorText,
  onOpen,
  onBack,
}: {
  engine: string;
  name: string;
  /** The one on screen. */
  current: string | null;
  errorText(code: string): string;
  onOpen(id: string): void;
  onBack(): void;
}) {
  const { t, i18n } = useTranslation();
  const [chats, setChats] = useState<AcpSavedChat[] | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState('');

  async function load() {
    const listed = await listAcpChatsCommand();
    if (listed.ok) setChats(listed.value.filter((chat) => chat.engine === engine));
    else setError(errorText(listed.code));
  }
  useEffect(() => {
    void load();
    // Once: the list is made each time it is shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function remove(id: string) {
    setDeleting(null);
    setError('');
    const deleted = await deleteAcpChatCommand(id);
    if (!deleted.ok) setError(errorText(deleted.code));
    await load();
  }

  function when(at: string): string {
    const date = new Date(at);
    const today = date.toDateString() === new Date().toDateString();
    return date.toLocaleString(
      i18n.language,
      today
        ? { hour: '2-digit', minute: '2-digit' }
        : { day: 'numeric', month: 'short', year: 'numeric' },
    );
  }

  return (
    <section aria-label={t('ownAgent.chats.title')}>
      <button
        type="button"
        onClick={onBack}
        className="mb-2 flex items-center gap-0.5 rounded-full px-1 text-[11.5px] text-nb-text-3 hover:text-nb-text-2"
      >
        <ChevronLeft size={12} aria-hidden />
        {t('ownAgent.chats.back')}
      </button>
      {error && (
        <p role="alert" className="mb-2 px-1 text-[11.5px] text-[var(--nb-danger)]">
          {error}
        </p>
      )}
      {!chats ? (
        !error && <StateMessage state="loading" message={t('ownAgent.chats.loading')} />
      ) : chats.length === 0 ? (
        <StateMessage
          state="empty"
          icon={MessagesSquare}
          message={t('ownAgent.chats.empty')}
        />
      ) : (
        <ul className="nb-ask-answer divide-y divide-[var(--nb-divider)] overflow-hidden">
          {chats.map((chat) => {
            const title = chat.title || t('noteList.untitled');
            return (
              <li key={chat.id}>
                <div className="flex items-center gap-1 pr-1.5">
                  <button
                    type="button"
                    aria-current={chat.id === current || undefined}
                    onClick={() => onOpen(chat.id)}
                    className="min-w-0 flex-1 px-3 py-2 text-left transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)]"
                  >
                    <span
                      className={cn(
                        'block truncate text-[12.5px]',
                        chat.id === current && 'font-semibold',
                      )}
                    >
                      {title}
                    </span>
                    <span className="block text-[11px] text-nb-text-3">
                      {when(chat.updatedAt)}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={t('ownAgent.chats.deleteNamed', { title })}
                    title={t('ownAgent.chats.delete')}
                    onClick={() => setDeleting(chat.id)}
                    className="grid size-7 shrink-0 place-items-center rounded-full text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-[var(--nb-danger)]"
                  >
                    <Trash2 size={12} aria-hidden />
                  </button>
                </div>
                {deleting === chat.id && (
                  <div role="alert" className="px-3 pb-2.5">
                    <p className="text-[11.5px] leading-snug text-nb-text-2">
                      {t('ownAgent.chats.deleteWarning', { name })}
                    </p>
                    <div className="mt-2 flex gap-1.5">
                      <GlassButton
                        size="sm"
                        variant="danger"
                        onClick={() => void remove(chat.id)}
                      >
                        {t('ownAgent.chats.delete')}
                      </GlassButton>
                      <GlassButton size="sm" onClick={() => setDeleting(null)}>
                        {t('ai.cancel')}
                      </GlassButton>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
