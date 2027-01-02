/**
 * Agent mode with the student's own agent (plan §2.1): a conversation, where
 * NotaBene's agent has a plan and a run.
 *
 * Rust owns the chat, so it goes on while this panel is closed, and coming
 * back shows it. The engine starts on a click or with the first message, never
 * because a panel was opened.
 */
import { Brain, Cpu, ExternalLink, History, Info, Plus } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassButton, GlassPopupButton } from '@/components/glass';
import type { AgentEngine } from '@/lib/adapters';
import type { AgentSkillId } from '@/lib/ai/agentSkills';
import {
  answerAcpCardCommand,
  chooseAcpOptionCommand,
  closeAcpChatCommand,
  isAcpChatBusy,
  listAcpEnginesCommand,
  listenToAcpChat,
  openAcpChatCommand,
  openCards,
  readAcpChatCommand,
  sendAcpMessageCommand,
  sendAcpSkillCommand,
  signInAcpCommand,
  stopAcpTurnCommand,
  undoAcpTurnCommand,
  type AcpResult,
} from '@/lib/commands/acpCommands';
import {
  ACP_ERRORS,
  type AcpChat,
  type AcpEngine,
  type AcpErrorCode,
  type AcpOption,
} from '@/lib/schema/acp';
import { useAcpStore } from '@/lib/state/acpStore';
import { useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { useUiStore } from '@/lib/state/uiStore';
import { cn } from '@/lib/utils/cn';
import { SkillSetup, type SkillStart } from './AgentSkills';
import { AgentStart } from './AgentStart';
import { AiComposer, AiModeTabs, WaitingLine } from './AiPanelParts';
import { OwnAgentChats } from './OwnAgentChats';
import { OwnAgentLines } from './OwnAgentLines';
import { useAgentScope } from './useAgentScope';

/** How near the end still counts as reading the end. */
const NEAR = 40;

export default function OwnAgentPanel({
  engine,
  noteId,
  agentOnly = false,
}: {
  engine: Exclude<AgentEngine, 'notabene'>;
  noteId: string | null;
  agentOnly?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const note = useEditorStore((state) => state.note);
  const setAgentMode = useAiStore((state) => state.setAgentMode);
  const readOnly = useSettingsStore((state) => state.settings.mcpScope === 'read');
  const startedBefore = useSettingsStore((state) =>
    state.settings.ownAgentsStarted.includes(engine),
  );
  const chat = useAcpStore((state) => state.chat);
  const { scope, control: scopeControl } = useAgentScope(noteId);

  const [found, setFound] = useState<AcpEngine | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [skill, setSkill] = useState<AgentSkillId | null>(null);
  /** The list of kept conversations is shown. */
  const [listing, setListing] = useState(false);
  /** Where to go once it is sure: a kept conversation, or `null` for a new one. */
  const [leaving, setLeaving] = useState<{ to: string | null } | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);

  const name = chat?.name ?? found?.name ?? '';
  const waiting = openCards(chat);

  async function look() {
    const engines = await listAcpEnginesCommand();
    if (engines.ok) setFound(engines.value.find((entry) => entry.id === engine) ?? null);
    else setError(errorText(engines.code));
  }
  useEffect(() => {
    void listenToAcpChat();
    void look();
    // Once: the panel is keyed on the engine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A task written elsewhere, as in the other agent's panel: the student reads
  // it and sends it themselves.
  const draft = useUiStore((state) => state.agentDraft);
  useEffect(() => {
    if (draft === null) return;
    setText(draft);
    useUiStore.getState().setAgentDraft(null);
    composerRef.current?.focus();
  }, [draft]);

  // Follow what arrives, unless the student went back to read something.
  useLayoutEffect(() => {
    const view = scroller.current;
    if (view && atEnd && chat?.lines.length) view.scrollTop = view.scrollHeight;
  }, [chat, atEnd]);

  function errorText(code: string): string {
    // In a conversation there may be changes to speak of.
    if (code === 'ACP_CRASHED' || code === 'ACP_BUSY')
      return t(`ownAgent.chat.error.${code}`);
    const known = ACP_ERRORS.find((entry) => entry === code);
    return t(`ownAgent.error.${known ?? 'ACP_CRASHED'}`);
  }

  async function attempt<T>(work: Promise<AcpResult<T>>): Promise<AcpResult<T>> {
    setError('');
    const result = await work;
    if (!result.ok) setError(errorText(result.code));
    return result;
  }

  /** The chat there is, or a new one. */
  async function ready(): Promise<AcpChat | null> {
    if (chat && chat.state !== 'saved' && chat.state !== 'ended') return chat;
    setOpening(true);
    const opened = await attempt(
      openAcpChatCommand(engine, i18n.language.startsWith('fr') ? 'fr' : 'en', chat?.id),
    );
    setOpening(false);
    return opened.ok ? useAcpStore.getState().chat : null;
  }

  async function send() {
    const message = text.trim();
    if (!message || opening) return;
    const open = await ready();
    if (!open) return;
    setAtEnd(true);
    const sent = await attempt(sendAcpMessageCommand(open.id, message, scope));
    // What was typed meanwhile is the start of the next one.
    if (sent.ok) setText((current) => (current.trim() === message ? '' : current));
  }

  async function startSkill(start: SkillStart) {
    const open = await ready();
    if (!open) return;
    const sent = await sendAcpSkillCommand(open.id, start);
    if (sent.ok) setSkill(null);
    else
      setError(acpCode(sent.details) ? errorText(acpCode(sent.details)!) : sent.message);
  }

  async function stop() {
    if (!chat) return;
    const stopped = await attempt(stopAcpTurnCommand(chat.id));
    // What was not sent goes back where it was written.
    if (stopped.ok && stopped.value.length)
      setText((current) => [...stopped.value, current].filter(Boolean).join('\n\n'));
  }

  async function undo(runId: string) {
    if (!chat) return;
    setError('');
    const result = await undoAcpTurnCommand(chat.id, runId);
    if (result.ok) return;
    const refused = (
      result.details as { undo?: { why: string; notes: string[] } } | undefined
    )?.undo;
    setError(
      refused
        ? t(`agent.undoRefused.${refused.why}`, {
            notes: refused.notes
              .map((title) => title || t('noteList.untitled'))
              .join(', '),
          })
        : acpCode(result.details)
          ? errorText(acpCode(result.details)!)
          : t('ownAgent.chat.undoFailed'),
    );
  }

  /** To another conversation. The one there is stays on this Mac. */
  async function leave(to: string | null, sure = false) {
    if (isAcpChatBusy(chat) && to !== chat?.id && !sure) return setLeaving({ to });
    setLeaving(null);
    if (to) {
      const read = await attempt(readAcpChatCommand(to));
      if (!read.ok) return;
      setAtEnd(true);
    } else if (chat) await attempt(closeAcpChatCommand(chat.id));
    setListing(false);
    setSkill(null);
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  async function openNote(id: string) {
    useUiStore.getState().selectNote(id);
    await useEditorStore.getState().openNote(id);
  }

  const missing =
    (!chat || chat.state === 'saved') && !!found && found.presence !== 'installed';
  const working = chat?.state === 'working';
  const starting = opening || chat?.state === 'starting';
  const blocked = missing || chat?.state === 'signedOut' || chat?.state === 'ended';
  const empty = !chat?.lines.length && !chat?.waiting.length;
  const status = starting
    ? t('ownAgent.chat.state.starting', { name })
    : working
      ? t(waiting.length ? 'ownAgent.chat.needsAnswer' : 'ownAgent.chat.state.working', {
          name,
        })
      : null;

  return (
    <div data-agent-panel className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex min-h-7 items-center gap-1">
        {!agentOnly && <AiModeTabs agent onChange={() => setAgentMode(false)} />}
        <span className="min-w-0 flex-1 truncate text-right text-[11.5px] text-nb-text-3">
          {name}
        </span>
        <button
          type="button"
          aria-label={t('ownAgent.chats.title')}
          title={t('ownAgent.chats.title')}
          aria-pressed={listing}
          onClick={() => setListing(!listing)}
          className={cn(
            'grid size-7 shrink-0 place-items-center rounded-full transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text-2',
            listing ? 'bg-[var(--nb-hover)] text-nb-text-2' : 'text-nb-text-3',
          )}
        >
          <History size={13} aria-hidden />
        </button>
        {chat && (
          <button
            type="button"
            aria-label={t('ownAgent.chat.new')}
            title={t('ownAgent.chat.new')}
            onClick={() => void leave(null)}
            className="grid size-7 shrink-0 place-items-center rounded-full text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text-2"
          >
            <Plus size={13} aria-hidden />
          </button>
        )}
      </div>

      {leaving && (
        <section role="alert" className="nb-ask-answer nb-agent-attention px-3.5 py-3">
          <p className="text-[12px] leading-snug">
            {t('ownAgent.chat.leaveWarning', { name })}
          </p>
          <div className="mt-2 flex gap-1.5">
            <GlassButton
              size="sm"
              variant="accent"
              onClick={() => void leave(leaving.to, true)}
            >
              {t('ownAgent.chat.leave')}
            </GlassButton>
            <GlassButton size="sm" onClick={() => setLeaving(null)}>
              {t('ai.cancel')}
            </GlassButton>
          </div>
        </section>
      )}

      <div
        ref={scroller}
        onScroll={(event) => {
          const view = event.currentTarget;
          setAtEnd(view.scrollHeight - view.scrollTop - view.clientHeight < NEAR);
        }}
        className="-mx-0.5 min-h-0 flex-1 space-y-3 overflow-y-auto px-0.5 pb-0.5"
      >
        {listing ? (
          <OwnAgentChats
            engine={engine}
            name={name}
            current={chat?.id ?? null}
            errorText={errorText}
            onOpen={(id) => void leave(id)}
            onBack={() => setListing(false)}
          />
        ) : skill ? (
          <SkillSetup
            key={skill}
            skill={skill}
            noteId={noteId}
            noteTitle={note?.title || t('editor.untitled')}
            courseId={note?.courseId ?? null}
            disabled={!!blocked}
            starting={opening}
            ownAgent={name}
            onBack={() => setSkill(null)}
            onStart={(start) => void startSkill(start)}
          />
        ) : empty ? (
          <>
            {!chat && found && !missing && (
              <Before
                engine={found}
                readOnly={readOnly}
                known={startedBefore}
                opening={opening}
                onStart={() => void ready()}
              />
            )}
            {!missing && (
              <AgentStart
                disabled={!!blocked || opening}
                taskContext={agentOnly}
                noteId={noteId}
                onPickSkill={setSkill}
                onPick={(suggestion) => {
                  setText(suggestion);
                  composerRef.current?.focus();
                }}
              />
            )}
          </>
        ) : (
          <OwnAgentLines
            chat={chat!}
            onAnswer={(card, decision) =>
              void attempt(answerAcpCardCommand(chat!.id, card, decision))
            }
            onUndo={(runId) => void undo(runId)}
            onOpenNote={(id) => void openNote(id)}
          />
        )}
        {status && !listing && (
          <div role="status" className="px-1">
            {waiting.length ? (
              <p className="text-[12px] font-medium text-nb-text-2">{status}</p>
            ) : (
              <WaitingLine>{status}</WaitingLine>
            )}
          </div>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-nb-xs bg-[color-mix(in_srgb,var(--nb-danger)_10%,transparent)] px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--nb-danger)]"
          >
            {error}
          </p>
        )}
      </div>

      {waiting.length > 0 && !atEnd && !listing && (
        <GlassButton
          size="sm"
          onClick={() =>
            scroller.current
              ?.querySelector(`[data-agent-card="${waiting[0]}"]`)
              ?.scrollIntoView({ block: 'center' })
          }
        >
          {t('ownAgent.chat.showWaiting', { count: waiting.length })}
        </GlassButton>
      )}

      {listing ? null : blocked ? (
        <NotReady
          chat={missing ? null : chat}
          found={found}
          errorText={errorText}
          onLook={() => void look()}
          onSignIn={(method) => void attempt(signInAcpCommand(chat!.id, method))}
          onGoOn={empty ? undefined : () => void ready()}
          onStartOver={() => void leave(null)}
        />
      ) : (
        <div>
          {chat?.error && (
            <p role="alert" className="mb-1.5 px-1 text-[11.5px] text-[var(--nb-danger)]">
              {errorText(chat.error)}
            </p>
          )}
          {chat?.unsaved && (
            <p role="status" className="mb-1.5 px-1 text-[11.5px] text-nb-text-2">
              {t('ownAgent.chats.unsaved')}
            </p>
          )}
          <AiComposer
            inputRef={composerRef}
            value={text}
            disabled={opening}
            busy={working}
            queues
            placeholder={t(
              empty ? 'agent.placeholder' : 'ownAgent.chat.messagePlaceholder',
            )}
            label={t('ownAgent.chat.message', { name })}
            submitLabel={t('ownAgent.chat.send')}
            stopLabel={t('ownAgent.chat.stop')}
            scope={scopeControl}
            onChange={setText}
            onSubmit={() => void send()}
            onStop={() => void stop()}
          />
          {chat && chat.options.length > 0 && (
            <div className="mt-1 flex items-center gap-0.5">
              {chat.options.map((option) => (
                <OptionButton
                  key={option.kind}
                  option={option}
                  disabled={chat.state !== 'ready'}
                  onChoose={(value) =>
                    void attempt(
                      chooseAcpOptionCommand(chat.id, engine, {
                        kind: option.kind,
                        value,
                      }),
                    )
                  }
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function acpCode(details: unknown): AcpErrorCode | undefined {
  return (details as { acp?: AcpErrorCode } | undefined)?.acp;
}

/** The engine's own model or effort. Its words, save the usual levels. */
function OptionButton({
  option,
  disabled,
  onChoose,
}: {
  option: AcpOption;
  disabled: boolean;
  onChoose(value: string): void;
}) {
  const { t } = useTranslation();
  const effort = option.kind === 'effort';
  return (
    <GlassPopupButton
      label={t(effort ? 'ownAgent.chat.effort' : 'ownAgent.chat.model')}
      value={option.current}
      icon={effort ? Brain : Cpu}
      disabled={disabled}
      className={effort ? 'shrink-0' : 'shrink'}
      onChange={(value) => value !== option.current && onChoose(value)}
      options={option.choices.map((choice) => ({
        value: choice.value,
        label: effort
          ? t(`ownAgent.chat.efforts.${choice.value}`, { defaultValue: choice.name })
          : choice.name,
        title: choice.description ?? undefined,
      }))}
    />
  );
}

/** What the student is told before an engine's first start. After that, only
 * what its state changes. */
function Before({
  engine,
  readOnly,
  known,
  opening,
  onStart,
}: {
  engine: AcpEngine;
  readOnly: boolean;
  known: boolean;
  opening: boolean;
  onStart(): void;
}) {
  const { t } = useTranslation();
  const values = { name: engine.name, maker: engine.maker };
  const start = (
    <GlassButton size="sm" disabled={opening} onClick={onStart}>
      {t('ownAgent.chat.start', values)}
    </GlassButton>
  );
  if (known)
    return (
      <div className="space-y-1.5 px-1">
        {readOnly && (
          <p className="text-[11.5px] leading-snug text-nb-text-3">
            {t('ownAgent.chat.beforeReadOnly')}
          </p>
        )}
        {start}
      </div>
    );
  return (
    <section className="nb-ask-answer px-3.5 py-3 text-[11.5px] leading-snug text-nb-text-2">
      <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-nb-text">
        <Info size={13} aria-hidden className="shrink-0 text-nb-text-3" />
        {t('ownAgent.chat.beforeTitle', values)}
      </p>
      <ul className="mt-1.5 list-disc space-y-1 pl-4">
        <li>{t('ownAgent.chat.beforeAccount', values)}</li>
        <li>{t('ownAgent.chat.beforeTools')}</li>
        <li>
          {t(
            engine.readsWithoutAsking ? 'ownAgent.readsFreely' : 'ownAgent.asksToRead',
            values,
          )}
        </li>
        <li>
          {t(readOnly ? 'ownAgent.chat.beforeReadOnly' : 'ownAgent.chat.beforeChanges')}
        </li>
        <li>{t('ownAgent.chat.beforeKept', values)}</li>
        {!engine.tried && <li>{t('ownAgent.untried', values)}</li>}
      </ul>
      <div className="mt-2.5">{start}</div>
      <p className="mt-1.5 text-nb-text-3">{t('ownAgent.chat.startHint')}</p>
    </section>
  );
}

/** In the composer's place: why nothing can be sent, and the one way on. */
function NotReady({
  chat,
  found,
  errorText,
  onLook,
  onSignIn,
  onGoOn,
  onStartOver,
}: {
  chat: AcpChat | null;
  found: AcpEngine | null;
  errorText(code: string): string;
  onLook(): void;
  onSignIn(method: string): void;
  /** Start it again where the conversation was. */
  onGoOn?(): void;
  onStartOver(): void;
}) {
  const { t } = useTranslation();
  const name = chat?.name ?? found?.name ?? '';
  const openSettings = () => {
    useUiStore.getState().setSettingsTab('agent');
    useUiStore.getState().setSettingsOpen(true);
  };
  let why: string;
  let actions;
  if (!chat) {
    why = t(
      found?.presence === 'adapterMissing'
        ? 'ownAgent.chat.adapterMissing'
        : 'ownAgent.chat.missing',
      { name },
    );
    actions = (
      <>
        <GlassButton size="sm" variant="accent" onClick={openSettings}>
          {t('ownAgent.chat.howToInstall')}
        </GlassButton>
        <GlassButton size="sm" onClick={onLook}>
          {t('ownAgent.searchAgain')}
        </GlassButton>
      </>
    );
  } else if (chat.state === 'signedOut') {
    const ways = chat.signIn.length > 0;
    why = chat.error
      ? errorText(chat.error)
      : t(ways ? 'ownAgent.chat.state.signedOut' : 'ownAgent.chat.signInElsewhere', {
          name,
        });
    actions = ways ? (
      chat.signIn.map((way) => (
        <GlassButton
          key={way.id}
          size="sm"
          variant="accent"
          onClick={() => onSignIn(way.id)}
        >
          <ExternalLink size={11} aria-hidden />
          {way.name}
        </GlassButton>
      ))
    ) : (
      <GlassButton size="sm" variant="accent" onClick={onStartOver}>
        {t('ownAgent.chat.new')}
      </GlassButton>
    );
  } else {
    why = chat.error ? errorText(chat.error) : t('ownAgent.error.ACP_ENDED');
    actions = (
      <>
        {onGoOn && (
          <GlassButton size="sm" variant="accent" onClick={onGoOn}>
            {t('ownAgent.chat.goOn')}
          </GlassButton>
        )}
        <GlassButton
          size="sm"
          variant={onGoOn ? 'default' : 'accent'}
          onClick={onStartOver}
        >
          {t('ownAgent.chat.new')}
        </GlassButton>
      </>
    );
  }
  return (
    <section className="nb-ask-answer px-3.5 py-3">
      <p role="status" className="text-[12px] leading-snug text-nb-text-2">
        {why}
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">{actions}</div>
    </section>
  );
}
