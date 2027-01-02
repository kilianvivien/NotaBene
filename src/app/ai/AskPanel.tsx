/**
 * Ask a question about the open note, its course, or the whole library.
 *
 * The inspector's AI tab, and the only AI surface that is a conversation rather
 * than a one-shot action — because the question a student actually has ("wait,
 * why does that follow?") is rarely answered in one turn.
 *
 * It streams, and the cancel button works mid-answer. It writes nothing: the
 * thread lives in `aiStore` for as long as the app is open and is never
 * persisted, so nothing here can reach a backup or an export. The one way an
 * answer becomes durable is the explicit "save as note" action, which goes
 * through the command layer like everything else.
 */
import {
  Check,
  ChevronRight,
  CircleHelp,
  Copy,
  Eraser,
  FileText,
  Globe,
  Lightbulb,
  ListChecks,
  StickyNote,
  type LucideIcon,
} from 'lucide-react';
import { openSearchHitCommand } from '@/lib/commands/pdfIndexCommands';
import { WebSources } from './WebSearch';
import { useWebSearch } from './useWebSearch';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassPopupButton } from '@/components/glass';
import {
  streamedText,
  type AskMode,
  type AskScope,
  type AskTurn,
  type Passage,
} from '@/lib/ai';
import { askAboutNotesCommand, saveAnswerAsNoteCommand } from '@/lib/commands';
import {
  beginRun,
  cancelRun,
  endRun,
  threadKey,
  EMPTY_THREAD,
  useAiStore,
} from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useUiStore } from '@/lib/state/uiStore';
import { inlineText } from '@/lib/review/lecture';
import { cn } from '@/lib/utils/cn';
import { aiErrorMessage } from './aiErrorMessage';
import {
  AiComposer,
  AiModeTabs,
  PanelIntro,
  StarterCard,
  WaitingLine,
} from './AiPanelParts';
import { AiRichText } from './AiRichText';
import { SCOPE_ICONS } from './scopeIcons';
import { useStageLabel } from './useAiStage';
import { useAiAvailability } from './useAiAvailability';

/** The three questions worth one click, each a card that says what it gets. */
const STARTERS: { key: 'summary' | 'explain' | 'quiz'; icon: LucideIcon }[] = [
  { key: 'summary', icon: ListChecks },
  { key: 'explain', icon: Lightbulb },
  { key: 'quiz', icon: CircleHelp },
];

export function AskPanel({ noteId }: { noteId: string }) {
  const { t } = useTranslation();
  const note = useEditorStore((state) => state.note);
  const mode = useAiStore((state) => state.askMode);
  const scope = useAiStore((state) => state.askScope);
  const key = threadKey(mode, scope);
  const thread =
    useAiStore(
      (state) => state.threads[noteId]?.[threadKey(state.askMode, state.askScope)],
    ) ?? EMPTY_THREAD;
  const running = useAiStore((state) => state.running) === 'ask';
  const clearThread = useAiStore((state) => state.clearThread);
  const setAskMode = useAiStore((state) => state.setAskMode);
  const setAskScope = useAiStore((state) => state.setAskScope);
  const setAgentMode = useAiStore((state) => state.setAgentMode);
  const selectNote = useUiStore((state) => state.selectNote);
  const availability = useAiAvailability('ask');

  const knowledge = mode === 'knowledge';
  const web = useWebSearch(availability, running, knowledge);
  const [question, setQuestion] = useState('');
  const [error, setError] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const empty = !thread.turns.length && !thread.streaming;

  // Follow the stream. A panel that makes you scroll to watch an answer arrive
  // is a panel you stop watching.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [thread.turns.length, thread.streaming]);

  /** A starter card asks at once: it says what it gets, so there is nothing
   * left to decide in the composer. */
  async function ask(text = question) {
    const asked = text.trim();
    if (!asked || !note || running) return;

    setError('');
    setQuestion('');
    // The thread a request belongs to is fixed when it starts: switching mode
    // or scope mid-answer must not drop the answer into the wrong conversation.
    const requestKey = key;
    const store = useAiStore.getState();
    store.commitTurn(noteId, requestKey, { role: 'user', content: asked });

    const signal = beginRun('ask');
    // Stop is answered here, not when the provider lets go: what had arrived
    // is kept, because the student asked to stop and not to throw away the
    // half they had already read.
    signal.addEventListener('abort', () => keepPartial(requestKey), { once: true });
    const result = await askAboutNotesCommand(
      {
        noteIds: [noteId],
        scope,
        mode,
        question: asked,
        ...(web.consume() && { webSearch: true }),
        history: thread.turns,
        citations: true,
      },
      {
        signal,
        onToken: (token) => {
          if (!signal.aborted)
            useAiStore.getState().appendToken(noteId, requestKey, token);
        },
      },
    );
    if (signal.aborted) return;
    endRun('ask', signal);

    if (result.ok) {
      store.commitTurn(noteId, requestKey, {
        role: 'assistant',
        content: result.value.answer,
        cited: result.value.cited,
        citations: result.value.citations,
        sources: result.value.sources,
        webSources: result.value.webSources,
        droppedCount: result.value.droppedCount,
      });
      return;
    }

    keepPartial(requestKey);
    if (result.code === 'cancelled') return;
    setError(aiErrorMessage(result, t));
  }

  /** Its references were never checked, so it is kept without them. */
  function keepPartial(requestKey: string) {
    const store = useAiStore.getState();
    const partial = streamedText(
      store.threads[noteId]?.[requestKey]?.streaming ?? '',
    ).trim();
    if (partial) {
      store.commitTurn(noteId, requestKey, { role: 'assistant', content: partial });
    } else {
      store.discardStreaming(noteId, requestKey);
    }
  }

  async function openPassage({ noteId: id, ...passage }: Passage) {
    selectNote(id);
    await openSearchHitCommand({ id, passage });
  }

  /** A citation is a way back into the note, which is the point of showing it. */
  async function openSource(source: NonNullable<AskTurn['sources']>[number]) {
    selectNote(source.noteId);
    await openSearchHitCommand({ id: source.noteId, anchor: source.moment?.anchor });
  }

  async function saveAnswer(answer: string, forQuestion: string) {
    if (!note) return;
    const result = await saveAnswerAsNoteCommand(note, forQuestion, answer);
    if (result.ok) {
      selectNote(result.value.id);
      await useEditorStore.getState().openNote(result.value.id);
    }
  }

  // What the question may read, beside the box it is typed in — where the
  // agent's scope sits too, so the two halves put the same thing in one place.
  const scopeControl = (
    <GlassPopupButton<AskScope>
      label={t('ai.askScope')}
      value={scope}
      onChange={setAskScope}
      disabled={running}
      icon={SCOPE_ICONS[scope]}
      className="shrink"
      options={[
        { value: 'note', label: t('ai.askScopeNote') },
        { value: 'linked', label: t('ai.askScopeLinked') },
        {
          value: 'course',
          label: t('ai.askScopeCourse'),
          // Nothing to search: an inbox note belongs to no course.
          disabled: !note?.courseId,
          title: note?.courseId ? undefined : t('ai.askScopeCourseDisabled'),
        },
        { value: 'library', label: t('ai.askScopeLibrary') },
      ]}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex min-h-7 items-center gap-1">
        <AiModeTabs
          agent={false}
          disabled={running}
          onChange={() => setAgentMode(true)}
        />
        {!empty && (
          <button
            type="button"
            aria-label={t('ai.clearThread')}
            title={t('ai.clearThread')}
            onClick={() => clearThread(noteId, key)}
            className="ml-auto grid size-7 shrink-0 place-items-center rounded-full text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text-2"
          >
            <Eraser size={13} aria-hidden />
          </button>
        )}
      </div>

      <div className="-mx-0.5 min-h-0 flex-1 space-y-3 overflow-y-auto px-0.5">
        {empty ? (
          <EmptyState
            disabled={!availability.available || running}
            onAsk={(text) => void ask(text)}
          />
        ) : (
          thread.turns.map((turn, index) => (
            <Bubble
              key={index}
              role={turn.role}
              content={turn.content}
              cited={turn.cited}
              citations={turn.citations}
              onOpenPassage={(passage) => void openPassage(passage)}
              mode={mode}
              sources={turn.sources}
              webSources={turn.webSources}
              droppedCount={turn.droppedCount}
              onOpenSource={openSource}
              onSave={
                turn.role === 'assistant' && turn.content
                  ? () =>
                      void saveAnswer(
                        turn.content,
                        thread.turns[index - 1]?.content ?? t('ai.ask'),
                      )
                  : undefined
              }
            />
          ))
        )}

        {thread.streaming && (
          <Bubble
            role="assistant"
            content={streamedText(thread.streaming)}
            mode={mode}
            streaming
          />
        )}
        {running && !thread.streaming && <Thinking />}
        {error && (
          <p
            role="alert"
            className="rounded-nb-xs bg-[color-mix(in_srgb,var(--nb-danger)_10%,transparent)] px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--nb-danger)]"
          >
            {error}
          </p>
        )}
        <div ref={endRef} />
      </div>

      <div className="flex flex-col gap-1">
        <AiComposer
          inputRef={composerRef}
          feature="ask"
          value={question}
          disabled={!availability.available}
          busy={running}
          // Says the same thing whether or not a provider is configured. The
          // pill below is the one that reports "connect a provider", and it is
          // the one you can click to do it.
          placeholder={t('ai.askPlaceholder')}
          label={t('ai.ask')}
          submitLabel={t('ai.send')}
          stopLabel={t('ai.stopRun')}
          scope={scopeControl}
          // A switch, because the choice is one thing being on or off: may
          // the model add what it knows, or is it held to the notes? An icon
          // beside the scope rather than a labelled line above the box — it
          // governs the next answer as the scope does, and its name and
          // meaning are in the tooltip.
          options={
            <>
              {web.control}
              <button
                type="button"
                role="switch"
                aria-checked={knowledge}
                aria-label={`${t('ai.askMode')}: ${t(`ai.askMode${knowledge ? 'Knowledge' : 'Note'}`)}`}
                title={`${t('ai.askModeSwitch')} — ${t(`ai.askIntro_${mode}`)}`}
                disabled={running}
                onClick={() => {
                  web.consume();
                  setAskMode(knowledge ? 'note' : 'knowledge');
                }}
                className={cn(
                  'grid size-6 shrink-0 place-items-center rounded-full',
                  'transition-colors duration-[var(--nb-t-fast)]',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]',
                  'disabled:cursor-not-allowed disabled:opacity-50',
                  knowledge
                    ? 'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]'
                    : 'text-nb-text-3 hover:bg-[var(--nb-hover)] hover:text-nb-text-2',
                )}
              >
                <Globe size={13} aria-hidden />
              </button>
            </>
          }
          onChange={setQuestion}
          onSubmit={() => void ask()}
          onStop={() => cancelRun('ask')}
        />
      </div>
    </div>
  );
}

/**
 * What the panel says before the first question — which is most of the time a
 * student spends looking at it. The same grammar as the agent's: a title, then
 * the things one click starts.
 */
function EmptyState({
  disabled,
  onAsk,
}: {
  disabled: boolean;
  onAsk(question: string): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3.5 px-0.5 pt-1">
      <PanelIntro title={t('ai.askEmptyTitle')} />
      <section>
        <ul aria-label={t('ai.askStartersHeading')} className="flex flex-wrap gap-2">
          {STARTERS.map(({ key, icon }) => (
            <li key={key}>
              <StarterCard
                compact
                icon={icon}
                title={t(`ai.askStarter.${key}.title`)}
                description={t(`ai.askStarter.${key}.description`)}
                disabled={disabled}
                onClick={() => onAsk(t(`ai.askSuggestion_${key}`))}
              />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Thinking() {
  const stage = useStageLabel();
  return (
    <div role="status" className="nb-ask-answer px-3.5 py-3">
      <WaitingLine>{stage}</WaitingLine>
    </div>
  );
}

function Bubble({
  role,
  content,
  cited,
  citations,
  onOpenPassage,
  mode,
  streaming = false,
  sources,
  webSources,
  droppedCount,
  onOpenSource,
  onSave,
}: {
  role: 'user' | 'assistant';
  content: string;
  /** The answer with its references, for the screen only. */
  cited?: string;
  citations?: Passage[];
  onOpenPassage?(passage: Passage): void;
  /** The thread's grounding, which every answer in it shares. */
  mode: AskMode;
  streaming?: boolean;
  sources?: AskTurn['sources'];
  webSources?: AskTurn['webSources'];
  droppedCount?: number;
  onOpenSource?(source: NonNullable<AskTurn['sources']>[number]): void;
  onSave?(): void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (role === 'user') {
    return (
      <div className="flex justify-end">
        <p className="nb-ask-question max-w-[86%] whitespace-pre-wrap break-words px-3 py-[7px] text-[13px] leading-snug">
          {content}
        </p>
      </div>
    );
  }

  const given = sources && sources.length > 1 ? sources : undefined;

  return (
    <div className="nb-answer-in nb-ask-answer px-3.5 pb-2 pt-3">
      <AiRichText
        markdown={cited ?? content}
        cite={
          citations && onOpenPassage
            ? (number) => {
                const passage = citations[number - 1];
                return (
                  passage && (
                    <Reference
                      number={number}
                      passage={passage}
                      onOpen={() => onOpenPassage(passage)}
                    />
                  )
                );
              }
            : undefined
        }
      />

      {webSources && <WebSources sources={webSources} />}
      {/* One quiet footer: where the answer came from, what it may rest on,
          and what you can do with it. It used to open with an "Answer"
          eyebrow and a "Notes + AI knowledge" chip — a label on the obvious
          and a sentence repeating the composer's switch. The switch's globe
          now marks an answer that may use the model's own knowledge. */}
      <div className="mt-2.5 flex min-h-6 items-start gap-0.5">
        {streaming ? (
          <span className="flex h-6 min-w-0 flex-1 items-center">
            <WaitingLine>{t('ai.writing')}</WaitingLine>
          </span>
        ) : given ? (
          <Sources
            sources={given}
            droppedCount={droppedCount ?? 0}
            onOpen={onOpenSource}
          />
        ) : (
          <span className="flex-1" />
        )}
        {mode === 'knowledge' && (
          <span
            role="img"
            aria-label={t('ai.askModeKnowledge')}
            title={t('ai.askModeKnowledge')}
            className="grid size-6 shrink-0 place-items-center text-nb-text-3"
          >
            <Globe size={12} aria-hidden />
          </span>
        )}
        {onSave && !streaming && (
          <>
            <BubbleAction
              icon={copied ? Check : Copy}
              label={copied ? t('common.copied') : t('common.copy')}
              onClick={() => {
                void navigator.clipboard?.writeText(content).then(() => setCopied(true));
              }}
            />
            <BubbleAction icon={StickyNote} label={t('ai.saveAsNote')} onClick={onSave} />
          </>
        )}
      </div>
    </div>
  );
}

/** The start of a passage, to recognise it without leaving the answer. */
const PREVIEW_LENGTH = 180;

/** A number in the answer that opens the block it rests on. */
function Reference({
  number,
  passage,
  onOpen,
}: {
  number: number;
  passage: Passage;
  onOpen(): void;
}) {
  const { t } = useTranslation();
  const title = passage.title || t('noteList.untitled');
  const words = inlineText(passage.node).trim();
  const preview =
    words.length > PREVIEW_LENGTH ? `${words.slice(0, PREVIEW_LENGTH)}…` : words;
  return (
    <button
      type="button"
      aria-label={t('ai.askCitation', { n: number, title })}
      title={preview ? `${title}\n${preview}` : title}
      onClick={onOpen}
      className={cn(
        'mx-px inline-grid h-[15px] min-w-[15px] place-items-center rounded-full px-1',
        'translate-y-[-2px] bg-[var(--nb-accent-soft)] align-baseline',
        'text-[10px] font-semibold leading-none tabular-nums text-[var(--nb-accent)]',
        'transition-colors duration-[var(--nb-t-fast)]',
        'hover:bg-[var(--nb-accent)] hover:text-[var(--nb-text-on-accent)]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]',
      )}
    >
      {number}
    </button>
  );
}

/**
 * Which notes the answer was given.
 *
 * Built from what was *sent*, never from what the model wrote — so a row always
 * opens a note that really exists and really was in the prompt. Shown only when
 * there is more than the open note to report; a single-source answer has
 * nothing to disclose.
 *
 * Closed by default, and that is the point. The citation list answers "where
 * did this come from", which is a question you ask about *one* answer in ten;
 * open, it put a wrapped field of chips under every reply in a 280px pane. The
 * count is the part worth having on screen, because it is what tells you there
 * is anything to check.
 */
function Sources({
  sources,
  droppedCount,
  onOpen,
}: {
  sources: NonNullable<AskTurn['sources']>;
  droppedCount: number;
  onOpen?(source: NonNullable<AskTurn['sources']>[number]): void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const listId = useId();

  return (
    <div className="min-w-0 flex-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          // Same height as the action buttons beside it, so the two sit on one
          // baseline whether the list below is open or shut.
          'inline-flex h-6 max-w-full items-center gap-1 rounded-full bg-[var(--nb-hover)] px-2.5',
          'text-[11.5px] font-medium text-nb-text-2',
          'transition-colors duration-[var(--nb-t-fast)]',
          'hover:text-nb-text-2 focus-visible:text-nb-text-2',
        )}
      >
        <ChevronRight
          size={11}
          aria-hidden
          className={cn(
            'shrink-0 transition-transform duration-[var(--nb-t-fast)]',
            open && 'rotate-90',
          )}
        />
        <span className="truncate">
          {t('ai.askSourcesCount', { count: sources.length })}
        </span>
      </button>

      {open && (
        <ul id={listId} className="mb-0.5 mt-0.5 flex flex-col gap-px">
          {sources.map((source) => (
            <li key={source.noteId}>
              <button
                type="button"
                onClick={() => onOpen?.(source)}
                title={source.truncated ? t('ai.askSourceTruncatedHint') : source.title}
                className={cn(
                  'flex w-full items-center gap-1.5 rounded-[7px] px-1.5 py-1',
                  'text-left text-[12px] text-nb-text-2',
                  'transition-colors duration-[var(--nb-t-fast)]',
                  'hover:bg-[var(--nb-hover)] hover:text-nb-text',
                )}
              >
                <FileText size={11} aria-hidden className="shrink-0 text-nb-text-3" />
                <span className="truncate">{source.title}</span>
                {source.moment && (
                  <span className="shrink-0 tabular-nums text-nb-text-3">
                    {source.moment.time}
                    {source.moment.page &&
                      ' · ' + t('ai.askSlide', { page: source.moment.page })}
                  </span>
                )}
                {source.truncated && (
                  <span className="shrink-0 text-nb-text-3">
                    {t('ai.askSourceTruncated')}
                  </span>
                )}
                {/* Development only, and untranslated on purpose: this is the
                    readout that says whether a note the search should have found
                    ranked just below the cut or never surfaced at all. Tuning the
                    weights without it is guesswork. */}
                {import.meta.env.DEV && (
                  <span className="ml-auto shrink-0 font-mono text-nb-text-3">
                    {source.score.toFixed(2)}
                  </span>
                )}
              </button>
            </li>
          ))}
          {droppedCount > 0 && (
            <li className="px-1 pt-0.5 text-[10.5px] text-nb-text-3">
              {t('ai.askSourcesMore', { count: droppedCount })}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** Icon-only, because the label is the same two words under every answer in a
 * pane this narrow, and the tooltip says them for anyone who needs asking. */
function BubbleAction({
  icon: Icon,
  label,
  onClick,
}: {
  icon: typeof StickyNote;
  label: string;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'grid size-6 shrink-0 place-items-center rounded-full text-nb-text-3',
        'transition-colors duration-[var(--nb-t-fast)]',
        'hover:bg-[var(--nb-hover)] hover:text-nb-text focus-visible:text-nb-text',
      )}
    >
      <Icon size={13} aria-hidden />
    </button>
  );
}
