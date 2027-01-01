/**
 * A conversation with the student's own agent, without its design (plan §2.1,
 * phase 4). It is here to prove the session: only a development build shows
 * it, and phase 5 replaces it with the real panel.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassButton } from '@/components/glass';
import type { AcpDecision } from '@/lib/adapters/acp/AcpAdapter';
import {
  answerAcpCardCommand,
  closeAcpChatCommand,
  listAcpEnginesCommand,
  listenToAcpChat,
  openAcpChatCommand,
  sendAcpMessageCommand,
  signInAcpCommand,
  stopAcpTurnCommand,
  undoAcpTurnCommand,
} from '@/lib/commands/acpCommands';
import {
  ACP_ERRORS,
  type AcpChat,
  type AcpEngine,
  type AcpLine,
  type AcpScope,
} from '@/lib/schema/acp';
import { useAcpStore } from '@/lib/state/acpStore';
import { AiRichText } from './AiRichText';

/** What went wrong, in the words of a conversation where they differ. */
function useErrorText() {
  const { t } = useTranslation();
  return (code: string) => {
    if (code === 'ACP_CRASHED' || code === 'ACP_BUSY') {
      return t(`ownAgent.chat.error.${code}`);
    }
    const known = ACP_ERRORS.find((entry) => entry === code);
    return t(`ownAgent.error.${known ?? 'ACP_CRASHED'}`);
  };
}

export default function OwnAgentChat({
  scope,
  onBack,
}: {
  scope: AcpScope;
  onBack(): void;
}) {
  const { t, i18n } = useTranslation();
  const chat = useAcpStore((state) => state.chat);
  const errorText = useErrorText();
  const [engines, setEngines] = useState<AcpEngine[] | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const [text, setText] = useState('');

  useEffect(() => {
    void listenToAcpChat();
    void listAcpEnginesCommand().then((found) => {
      setEngines(found.ok ? found.value : []);
    });
  }, []);

  /** Run one thing, and say why when it did not work. */
  async function attempt<T extends { ok: boolean }>(work: Promise<T>): Promise<T> {
    setError('');
    const result = await work;
    if (!result.ok && 'code' in result) setError(errorText(String(result.code)));
    return result;
  }

  async function send() {
    if (!chat || !text.trim()) return;
    if ((await attempt(sendAcpMessageCommand(chat.id, text))).ok) setText('');
  }

  async function stop(id: string) {
    const result = await attempt(stopAcpTurnCommand(id));
    // What was not sent goes back where it was written.
    if (result.ok && result.value.length) {
      setText((current) => [...result.value, current].filter(Boolean).join('\n\n'));
    }
  }

  async function undo(id: string, runId: string) {
    setError('');
    const result = await undoAcpTurnCommand(id, runId);
    if (result.ok) return;
    const details = result.details as
      { acp?: string; undo?: { why: string; notes: string[] } } | undefined;
    if (details?.undo) {
      const names = details.undo.notes.map((name) => name || t('noteList.untitled'));
      setError(t(`agent.undoRefused.${details.undo.why}`, { notes: names.join(', ') }));
    } else {
      setError(errorText(details?.acp ?? result.code));
    }
  }

  async function start(engine: string) {
    setOpening(true);
    await attempt(openAcpChatCommand(engine, scope, i18n.language.slice(0, 2)));
    setOpening(false);
  }

  const problem = error && (
    <p role="alert" className="text-[var(--nb-danger)]">
      {error}
    </p>
  );

  if (!chat) {
    return (
      <div className="space-y-2 overflow-y-auto text-[12px]">
        <p>{t('ownAgent.chat.before')}</p>
        {engines
          ?.filter((engine) => engine.presence === 'installed')
          .map((engine) => (
            <div key={engine.id} className="space-y-1">
              <GlassButton
                size="sm"
                disabled={opening}
                onClick={() => void start(engine.id)}
              >
                {t('ownAgent.chat.start', { name: engine.name })}
              </GlassButton>
              <p className="text-nb-text-3">
                {t(
                  engine.readsWithoutAsking
                    ? 'ownAgent.readsFreely'
                    : 'ownAgent.asksToRead',
                )}
              </p>
            </div>
          ))}
        {problem}
        <GlassButton size="sm" onClick={onBack}>
          {t('ownAgent.chat.back')}
        </GlassButton>
      </div>
    );
  }

  const working = chat.state === 'working';
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 text-[12px]">
      <p role="status">
        {t(`ownAgent.chat.state.${chat.state}`, { name: chat.name })}
        {chat.error && ` ${errorText(chat.error)}`}
      </p>
      <ol className="min-h-0 flex-1 select-text space-y-2 overflow-y-auto">
        {chat.lines.map((line) => (
          <li key={line.id}>
            <Line
              line={line}
              onAnswer={(card, decision) =>
                void attempt(answerAcpCardCommand(chat.id, card, decision))
              }
            />
          </li>
        ))}
        {undoable(chat).map((runId, index, all) => (
          <li key={runId}>
            <GlassButton
              size="sm"
              disabled={working}
              onClick={() => void undo(chat.id, runId)}
            >
              {index === all.length - 1
                ? t('ownAgent.chat.undoLast')
                : t('ownAgent.chat.undoEarlier', { count: all.length - 1 - index })}
            </GlassButton>
          </li>
        ))}
        {chat.waiting.map((message, index) => (
          <li key={index} className="text-nb-text-3">
            {t('ownAgent.chat.waiting', { text: message })}
          </li>
        ))}
      </ol>
      {problem}
      {chat.state === 'signedOut' &&
        chat.signIn.map((way) => (
          <GlassButton
            key={way.id}
            size="sm"
            onClick={() => void attempt(signInAcpCommand(chat.id, way.id))}
          >
            {way.name}
          </GlassButton>
        ))}
      {chat.state !== 'ended' && (
        <textarea
          aria-label={t('ownAgent.chat.message')}
          rows={3}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey) return;
            // macOS composes accents with Return.
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
          className="w-full rounded-nb-sm border border-[var(--nb-control-border)] bg-[var(--nb-control-surface)] p-2"
        />
      )}
      <div className="flex flex-wrap gap-1.5">
        {chat.state !== 'ended' && (
          <GlassButton size="sm" disabled={!text.trim()} onClick={() => void send()}>
            {t('ownAgent.chat.send')}
          </GlassButton>
        )}
        {working && (
          <GlassButton size="sm" onClick={() => void stop(chat.id)}>
            {t('ownAgent.chat.stop')}
          </GlassButton>
        )}
        <GlassButton size="sm" onClick={() => void attempt(closeAcpChatCommand(chat.id))}>
          {t('ownAgent.chat.close')}
        </GlassButton>
        <GlassButton size="sm" onClick={onBack}>
          {t('ownAgent.chat.back')}
        </GlassButton>
      </div>
    </div>
  );
}

/** The turns that changed something and were not undone, oldest first. */
function undoable(chat: AcpChat): string[] {
  const undone = new Set(
    chat.lines.flatMap(({ body }) => (body.kind === 'undone' ? [body.undone] : [])),
  );
  const changed = chat.lines.flatMap(({ runId, body }) =>
    runId && body.kind === 'change' && body.answer === 'done' ? [runId] : [],
  );
  return [...new Set(changed)].filter((runId) => !undone.has(runId));
}

function Line({
  line,
  onAnswer,
}: {
  line: AcpLine;
  onAnswer(card: string, decision: AcpDecision): void;
}) {
  const { t } = useTranslation();
  const { body } = line;
  switch (body.kind) {
    case 'student':
      return <p className="whitespace-pre-wrap font-semibold">{body.text}</p>;
    case 'agent':
      return <AiRichText markdown={body.text} />;
    case 'thought':
      return (
        <details>
          <summary>{t('ownAgent.chat.thought')}</summary>
          <p className="whitespace-pre-wrap">{body.text}</p>
        </details>
      );
    case 'plan':
      return (
        <ul>
          {body.steps.map((step, index) => (
            <li key={index}>
              {step.status === 'completed' ? '✓' : '·'} {step.text}
            </li>
          ))}
        </ul>
      );
    case 'tool':
      return (
        <p className="break-words text-nb-text-3">
          {body.title} · {t(`ownAgent.chat.progress.${body.progress}`)}
        </p>
      );
    case 'read':
      return (
        <p className="text-nb-text-3">
          {t(`mcp.tool_${body.tool}`)}
          {body.note && ` · ${body.note.title || t('noteList.untitled')}`}
        </p>
      );
    case 'ask':
      return (
        <section className="space-y-1 border border-[var(--nb-divider)] p-2">
          <p>{t('ownAgent.chat.asks', { title: body.title })}</p>
          {body.detail && (
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all">
              {body.detail}
            </pre>
          )}
          {body.cut && <p>{t('ownAgent.chat.cut')}</p>}
          {body.answer === 'open' ? (
            <Answers onAnswer={(decision) => onAnswer(body.ask, decision)} />
          ) : (
            <p>{t(`ownAgent.chat.answer.${body.answer}`)}</p>
          )}
        </section>
      );
    case 'change': {
      const { card, answer } = body;
      const names = [
        ...card.change.notes.map((note) => note.title || t('noteList.untitled')),
        ...(card.change.task ? [card.change.task.title] : []),
        ...card.change.courses.map((course) => course.title),
      ];
      return (
        <section className="space-y-1 border border-[var(--nb-divider)] p-2">
          <p>{[t(`mcp.tool_${card.tool}`), ...names].join(' · ')}</p>
          {card.change.hunks.map((hunk, index) => (
            <div key={index} className="whitespace-pre-wrap">
              {hunk.before.length > 0 && <del>{hunk.before.join('\n\n')}</del>}
              {hunk.after.length > 0 && (
                <ins className="block no-underline">{hunk.after.join('\n\n')}</ins>
              )}
            </div>
          ))}
          <details>
            <summary>{t('ownAgent.chat.details')}</summary>
            <pre className="whitespace-pre-wrap break-all">
              {JSON.stringify(card.change.arguments, null, 2)}
            </pre>
          </details>
          {(answer === 'open' || answer === 'late') && (
            <Answers
              onAnswer={(decision) => onAnswer(card.id, decision)}
              chat={!card.always}
            />
          )}
          {answer !== 'open' && <p>{t(`ownAgent.chat.answer.${answer}`)}</p>}
        </section>
      );
    }
    case 'notice':
      return (
        <p className="text-nb-text-3">
          {t(`ownAgent.chat.notice.${body.notice}`)} {body.detail}
        </p>
      );
    case 'undone':
      return (
        <div className="text-nb-text-3">
          <p>{t('ownAgent.chat.undone')}</p>
          {body.kept.map((kept) => (
            <p key={`${kept.kind}:${kept.id}`}>
              {t(`agent.undoKept.${kept.why}`, { name: kept.name })}
            </p>
          ))}
        </div>
      );
  }
}

function Answers({
  onAnswer,
  chat = false,
}: {
  onAnswer(decision: AcpDecision): void;
  /** Offer *Allow for this chat*, never for the engine's own tools. */
  chat?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap gap-1.5">
      <GlassButton size="sm" onClick={() => onAnswer('once')}>
        {t('ownAgent.chat.once')}
      </GlassButton>
      {chat && (
        <GlassButton size="sm" onClick={() => onAnswer('chat')}>
          {t('ownAgent.chat.allow')}
        </GlassButton>
      )}
      <GlassButton size="sm" onClick={() => onAnswer('no')}>
        {t('ownAgent.chat.no')}
      </GlassButton>
    </div>
  );
}
