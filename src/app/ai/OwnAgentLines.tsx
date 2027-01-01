/**
 * The conversation with the student's own agent, turn by turn. What it read
 * and did sits in one quiet list; what it asks for is a card with the change
 * itself in it, because there is no plan review with this agent.
 */
import { Check, ChevronRight, Loader2, RotateCcw, Terminal, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassButton } from '@/components/glass';
import type { AcpDecision } from '@/lib/adapters/acp/AcpAdapter';
import type { AcpCard, AcpChat, AcpLine } from '@/lib/schema/acp';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { cn } from '@/lib/utils/cn';
import { changeInWords } from './acpChange';
import { Instruction } from './AgentRunView';
import { AiRichText } from './AiRichText';

type Body = AcpLine['body'];
type BodyOf<K extends Body['kind']> = Extract<Body, { kind: K }>;

interface Actions {
  onAnswer(card: string, decision: AcpDecision): void;
  onUndo(runId: string): void;
  onOpenNote(noteId: string): void;
}

interface Turn {
  runId: string | null;
  lines: AcpLine[];
}

/** A turn's lines together, in the order the turns began: a card answered
 * late still belongs to the turn that asked. */
function turnsOf(lines: AcpLine[]): Turn[] {
  const turns: Turn[] = [];
  for (const line of lines) {
    const turn = line.runId && turns.find((entry) => entry.runId === line.runId);
    if (turn) turn.lines.push(line);
    else turns.push({ runId: line.runId, lines: [line] });
  }
  return turns;
}

const QUIET: Body['kind'][] = ['read', 'tool', 'thought'];

export function OwnAgentLines({ chat, ...actions }: { chat: AcpChat } & Actions) {
  const { t } = useTranslation();
  const turns = turnsOf(chat.lines);
  const undone = new Set(
    chat.lines.flatMap(({ body }) => (body.kind === 'undone' ? [body.undone] : [])),
  );
  const working = chat.state === 'working';
  return (
    <>
      {turns.map((turn, index) => {
        const changed = turn.lines.some(
          ({ body }) => body.kind === 'change' && body.answer === 'done',
        );
        const live = working && index === turns.length - 1;
        return (
          <div key={turn.lines[0]!.id} className="space-y-2.5">
            {blocks(turn.lines).map((block) =>
              'quiet' in block ? (
                <Steps key={block.id} lines={block.quiet} live={live} {...actions} />
              ) : (
                <LineView key={block.id} body={block.body} {...actions} />
              ),
            )}
            {turn.runId && changed && !undone.has(turn.runId) && !live && (
              <button
                type="button"
                disabled={working}
                title={working ? t('ownAgent.chat.undoLater') : undefined}
                onClick={() => actions.onUndo(turn.runId!)}
                className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[11.5px] font-medium text-nb-text-2 transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text disabled:opacity-50"
              >
                <RotateCcw size={11} aria-hidden />
                {t('ownAgent.chat.undoTurn')}
              </button>
            )}
          </div>
        );
      })}
      {chat.waiting.map((message, index) => (
        <div key={index} className="opacity-60">
          <Instruction clamp label={t('ownAgent.chat.queued')}>
            {message}
          </Instruction>
          <p aria-hidden className="mt-0.5 pr-1 text-right text-[10.5px] text-nb-text-3">
            {t('ownAgent.chat.queued')}
          </p>
        </div>
      ))}
    </>
  );
}

type Block = { id: number; quiet: AcpLine[] } | { id: number; body: Body };

/** Steps that follow each other share one list. */
function blocks(lines: AcpLine[]): Block[] {
  const found: Block[] = [];
  for (const line of lines) {
    const last = found.at(-1);
    if (!QUIET.includes(line.body.kind)) found.push({ id: line.id, body: line.body });
    else if (last && 'quiet' in last) last.quiet.push(line);
    else found.push({ id: line.id, quiet: [line] });
  }
  return found;
}

function Steps({
  lines,
  live,
  onOpenNote,
}: { lines: AcpLine[]; live: boolean } & Pick<Actions, 'onOpenNote'>) {
  const { t } = useTranslation();
  // Open while it works, and one line to come back to afterwards.
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? live;
  return (
    <section>
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => setOpen(!shown)}
        className="flex items-center gap-1 rounded-full px-1 text-[11.5px] text-nb-text-3 hover:text-nb-text-2"
      >
        <ChevronRight
          size={10}
          aria-hidden
          className={cn(
            'transition-transform duration-[var(--nb-t-fast)]',
            shown && 'rotate-90',
          )}
        />
        {t('ownAgent.chat.steps', { count: lines.length })}
      </button>
      {shown && (
        <ul className="nb-ask-answer mt-1 divide-y divide-[var(--nb-divider)] overflow-hidden">
          {lines.map(({ id, body }) => (
            <li
              key={id}
              className="px-2.5 py-1.5 text-[11.5px] leading-snug text-nb-text-2"
            >
              <Step body={body} onOpenNote={onOpenNote} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Step({ body, onOpenNote }: { body: Body } & Pick<Actions, 'onOpenNote'>) {
  const { t } = useTranslation();
  if (body.kind === 'read') {
    const { note } = body;
    return (
      <span className="flex items-center gap-1.5">
        <Check size={11} aria-hidden className="shrink-0 text-[var(--nb-success)]" />
        {note ? (
          <>
            <span className="min-w-0 flex-1 truncate">
              {t('agent.did_read_note', { title: note.title || t('noteList.untitled') })}
            </span>
            <OpenNote note={note} onOpenNote={onOpenNote} />
          </>
        ) : (
          <span className="min-w-0 truncate">{t(`mcp.tool_${body.tool}`)}</span>
        )}
      </span>
    );
  }
  if (body.kind === 'thought') {
    return (
      <details>
        <summary className="cursor-pointer text-nb-text-3">
          {t('ownAgent.chat.thought')}
        </summary>
        <p className="mt-1 whitespace-pre-wrap text-nb-text-3">{body.text}</p>
      </details>
    );
  }
  if (body.kind !== 'tool') return null;
  const Icon = { running: Loader2, done: Check, failed: X, stopped: X }[body.progress];
  return (
    <span className="flex items-center gap-1.5">
      <Icon
        size={11}
        aria-hidden
        className={cn(
          'shrink-0 text-nb-text-3',
          body.progress === 'running' && 'animate-spin',
        )}
      />
      <span className="min-w-0 flex-1 truncate" title={body.title}>
        {body.title}
      </span>
      <span className="sr-only">{t(`ownAgent.chat.progress.${body.progress}`)}</span>
    </span>
  );
}

function OpenNote({
  note,
  onOpenNote,
}: { note: { id: string; title: string } } & Pick<Actions, 'onOpenNote'>) {
  const { t } = useTranslation();
  const title = note.title || t('noteList.untitled');
  return (
    <button
      type="button"
      aria-label={t('ownAgent.chat.openNamed', { title })}
      onClick={() => onOpenNote(note.id)}
      className="shrink-0 rounded-full px-1.5 font-medium text-[var(--nb-accent)] hover:bg-[var(--nb-hover)]"
    >
      {t('ownAgent.chat.open')}
    </button>
  );
}

function LineView({ body, onAnswer, onOpenNote }: { body: Body } & Actions) {
  const { t } = useTranslation();
  switch (body.kind) {
    case 'student':
      return <Instruction>{body.text}</Instruction>;
    case 'agent':
      return (
        <div className="nb-ask-answer px-3.5 py-3">
          <AiRichText className="text-[12.5px] leading-normal" markdown={body.text} />
        </div>
      );
    case 'plan':
      return (
        <section className="nb-ask-answer px-3.5 py-3 text-[12px] leading-snug">
          <p className="text-[11.5px] text-nb-text-3">{t('ownAgent.chat.itsPlan')}</p>
          <ol className="mt-1 space-y-1">
            {body.steps.map((step, index) => (
              <li key={index} className="flex gap-1.5">
                <span aria-hidden className="w-3 shrink-0 text-nb-text-3">
                  {step.status === 'completed' ? '✓' : '·'}
                </span>
                <span className={cn(step.status === 'completed' && 'text-nb-text-3')}>
                  {step.text}
                </span>
              </li>
            ))}
          </ol>
        </section>
      );
    case 'ask':
      return <AskCard body={body} onAnswer={onAnswer} />;
    case 'change':
      return <ChangeCard body={body} onAnswer={onAnswer} onOpenNote={onOpenNote} />;
    case 'notice':
      return (
        <p className="px-1 text-[11.5px] leading-snug text-nb-text-3">
          {t(`ownAgent.chat.notice.${body.notice}`)} {body.detail}
        </p>
      );
    case 'undone':
      return (
        <div className="px-1 text-[11.5px] leading-snug text-nb-text-3">
          <p>{t('ownAgent.chat.undone')}</p>
          {body.kept.length > 0 && (
            <>
              <p className="mt-1 font-medium text-nb-text-2">
                {t('agent.undoKept.title')}
              </p>
              <ul>
                {body.kept.map((kept) => (
                  <li key={`${kept.kind}:${kept.id}`}>
                    {t(`agent.undoKept.${kept.why}`, {
                      name: kept.name || t('noteList.untitled'),
                    })}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      );
    default:
      return null;
  }
}

function CardShell({
  waits,
  id,
  children,
}: {
  waits: boolean;
  id: string;
  children: ReactNode;
}) {
  return (
    <section
      data-agent-card={waits ? id : undefined}
      className={cn('nb-ask-answer px-3.5 py-3', waits && 'nb-agent-attention')}
    >
      {children}
    </section>
  );
}

/** One of the engine's own tools. Never covered by *Allow for this chat*. */
function AskCard({
  body,
  onAnswer,
}: { body: BodyOf<'ask'> } & Pick<Actions, 'onAnswer'>) {
  const { t } = useTranslation();
  const open = body.answer === 'open';
  return (
    <CardShell waits={open} id={body.ask}>
      <p className="flex items-start gap-1.5 text-[12.5px] font-semibold leading-snug">
        <Terminal size={13} aria-hidden className="mt-px shrink-0 text-nb-text-3" />
        <span className="min-w-0">{body.title}</span>
      </p>
      <p className="mt-1 text-[11.5px] leading-snug text-nb-text-3">
        {t('ownAgent.chat.asks')}
      </p>
      {body.detail && (
        <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-[10px] bg-[var(--nb-inset-surface)] px-2.5 py-2 font-mono text-[11px] leading-relaxed">
          {body.detail}
        </pre>
      )}
      {body.cut && (
        <p className="mt-1.5 text-[11.5px] leading-snug text-[var(--nb-warn)]">
          {t('ownAgent.chat.cut')}
        </p>
      )}
      {open ? (
        <Answers onAnswer={(decision) => onAnswer(body.ask, decision)} />
      ) : (
        <Outcome answer={body.answer} />
      )}
    </CardShell>
  );
}

function ChangeCard({
  body,
  onAnswer,
  onOpenNote,
}: { body: BodyOf<'change'> } & Pick<Actions, 'onAnswer' | 'onOpenNote'>) {
  const { t, i18n } = useTranslation();
  const { card, answer } = body;
  const courses = useLibraryStore((state) => state.courses);
  const sections = useLibraryStore((state) => state.sections);
  const tags = useLibraryStore((state) => state.tags);
  const refreshSections = useLibraryStore((state) => state.refreshSections);
  // A section is named by its id alone, and only open courses have theirs read.
  useEffect(() => {
    const { sections: known } = useLibraryStore.getState();
    for (const course of card.change.courses) {
      if (!known[course.id]) void refreshSections(course.id);
    }
  }, [card, refreshSections]);

  const words = changeInWords(card, { courses, sections, tags }, t, i18n.language);
  const waits = answer === 'open' || answer === 'late';
  const { notes, hunks } = card.change;
  return (
    <CardShell waits={waits} id={card.id}>
      <p className="text-[12.5px] font-semibold leading-snug">{words.title}</p>
      {words.lines.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-[12px] leading-snug text-nb-text-2">
          {words.lines.map((line, index) => (
            <li key={index} className="whitespace-pre-wrap break-words">
              {line}
            </li>
          ))}
        </ul>
      )}
      {/* Every one of them: this is what the student says yes to. */}
      {notes.length > 1 && card.tool !== 'link_mentions' && (
        <ul className="mt-2 max-h-40 overflow-y-auto rounded-[10px] bg-[var(--nb-inset-surface)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-nb-text-2">
          {notes.map((note) => (
            <li key={note.id} className="truncate" title={note.title}>
              {note.title || t('noteList.untitled')}
            </li>
          ))}
        </ul>
      )}
      {hunks.length > 0 && <Hunks hunks={hunks} />}
      <details
        // What could not be put into words is shown as it is.
        open={(waits && !words.complete) || undefined}
        className="mt-2 text-[11px] text-nb-text-3"
      >
        <summary className="cursor-pointer">{t('ownAgent.chat.details')}</summary>
        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[10.5px] leading-relaxed">
          {JSON.stringify(card.change.arguments, null, 2)}
        </pre>
      </details>
      {answer !== 'open' && (
        <div className="flex items-center justify-between gap-2">
          <Outcome answer={answer} error={body.error} />
          {answer === 'done' && notes.length === 1 && (
            <span className="mt-2 text-[11.5px]">
              <OpenNote note={notes[0]!} onOpenNote={onOpenNote} />
            </span>
          )}
        </div>
      )}
      {waits && (
        <Answers
          chat={!card.always}
          onAnswer={(decision) => onAnswer(card.id, decision)}
        />
      )}
    </CardShell>
  );
}

/** Past this much text a change is folded, and says so. */
const LONG = 900;

/** The blocks before and after, as the note will show them. */
function Hunks({ hunks }: { hunks: AcpCard['change']['hunks'] }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const size = hunks
    .flatMap((hunk) => [...hunk.before, ...hunk.after])
    .reduce((sum, block) => sum + block.length, 0);
  const folded = size > LONG && !all;
  return (
    <div className="mt-2">
      <div className={cn('space-y-2', folded && 'max-h-52 overflow-hidden')}>
        {hunks.map((hunk, index) => (
          <div
            key={index}
            className="overflow-hidden rounded-[10px] border border-[var(--nb-divider)] text-[12px] leading-normal"
          >
            {hunk.before.length > 0 && (
              <del className="block bg-[color-mix(in_srgb,var(--nb-danger)_8%,transparent)] px-2.5 py-1.5 text-nb-text-2 no-underline">
                <span className="mb-0.5 block text-[10.5px] text-nb-text-3">
                  {t('ownAgent.chat.before')}
                </span>
                <AiRichText markdown={hunk.before.join('\n\n')} />
              </del>
            )}
            {hunk.after.length > 0 && (
              <ins className="block bg-[color-mix(in_srgb,var(--nb-success)_10%,transparent)] px-2.5 py-1.5 no-underline">
                <span className="mb-0.5 block text-[10.5px] text-nb-text-3">
                  {t(hunk.before.length ? 'ownAgent.chat.after' : 'ownAgent.chat.added')}
                </span>
                <AiRichText markdown={hunk.after.join('\n\n')} />
              </ins>
            )}
          </div>
        ))}
      </div>
      {size > LONG && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className="mt-1 rounded-full px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--nb-accent)] hover:bg-[var(--nb-hover)]"
        >
          {t(all ? 'ownAgent.chat.showLess' : 'ownAgent.chat.showAll')}
        </button>
      )}
    </div>
  );
}

function Outcome({
  answer,
  error,
}: {
  answer: BodyOf<'change'>['answer'];
  error?: string | null;
}) {
  const { t } = useTranslation();
  const moved = answer === 'failed' && error === 'conflict';
  return (
    <p
      className={cn(
        'mt-2 flex items-center gap-1 text-[11.5px] leading-snug',
        answer === 'failed' ? 'text-[var(--nb-danger)]' : 'text-nb-text-3',
      )}
    >
      {answer === 'done' && (
        <Check size={11} aria-hidden className="shrink-0 text-[var(--nb-success)]" />
      )}
      {t(moved ? 'ownAgent.chat.answer.conflict' : `ownAgent.chat.answer.${answer}`)}
    </p>
  );
}

function Answers({
  onAnswer,
  chat = false,
}: {
  onAnswer(decision: AcpDecision): void;
  /** Offer *Allow for this chat*: never for the engine's own tools. */
  chat?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-2.5 flex flex-wrap gap-1.5">
      <GlassButton size="sm" variant="accent" onClick={() => onAnswer('once')}>
        {t('ownAgent.chat.once')}
      </GlassButton>
      <GlassButton size="sm" onClick={() => onAnswer('no')}>
        {t('ownAgent.chat.no')}
      </GlassButton>
      {chat && (
        <GlassButton
          size="sm"
          variant="ghost"
          title={t('ownAgent.chat.allowHint')}
          onClick={() => onAnswer('chat')}
        >
          {t('ownAgent.chat.allow')}
        </GlassButton>
      )}
    </div>
  );
}
