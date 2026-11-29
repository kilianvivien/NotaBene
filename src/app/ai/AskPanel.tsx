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
  Lightbulb,
  ListChecks,
  Sparkles,
  StickyNote,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassPopupButton } from '@/components/glass';
import type { AskMode, AskScope, AskTurn } from '@/lib/ai';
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
import { cn } from '@/lib/utils/cn';
import { aiErrorMessage } from './aiErrorMessage';
import { AiModeSwitch } from './AiModeSwitch';
import {
  AiComposer,
  AiModeTabs,
  Eyebrow,
  PanelIntro,
  StarterCard,
  WaitingLine,
} from './AiPanelParts';
import { AiRichText } from './AiRichText';
import { SCOPE_ICONS } from './scopeIcons';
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
    const result = await askAboutNotesCommand(
      {
        noteIds: [noteId],
        scope,
        mode,
        question: asked,
        history: thread.turns,
      },
      {
        signal,
        onToken: (token) => useAiStore.getState().appendToken(noteId, requestKey, token),
      },
    );
    endRun('ask', signal);

    if (result.ok) {
      store.commitTurn(noteId, requestKey, {
        role: 'assistant',
        content: result.value.answer,
        sources: result.value.sources,
        droppedCount: result.value.droppedCount,
      });
      return;
    }

    // A cancelled answer keeps whatever streamed in — the student asked to
    // stop, not to throw away the half they had already read.
    const partial = useAiStore.getState().threads[noteId]?.[requestKey]?.streaming ?? '';
    if (partial) {
      store.commitTurn(noteId, requestKey, {
        role: 'assistant',
        content: partial,
      });
    } else {
      store.discardStreaming(noteId, requestKey);
    }
    if (result.code === 'cancelled') return;
    setError(aiErrorMessage(result, t));
  }

  /** A citation is a way back into the note, which is the point of showing it. */
  async function openSource(sourceNoteId: string) {
    selectNote(sourceNoteId);
    await useEditorStore.getState().openNote(sourceNoteId);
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
            className="ml-auto grid size-7 shrink-0 place-items-center rounded-nb-xs text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text-2"
          >
            <Eraser size={13} aria-hidden />
          </button>
        )}
      </div>

      <div className="-mx-0.5 min-h-0 flex-1 space-y-2.5 overflow-y-auto px-0.5">
        {empty ? (
          <EmptyState
            mode={mode}
            scope={scope}
            disabled={!availability.available || running}
            onAsk={(text) => void ask(text)}
          />
        ) : (
          thread.turns.map((turn, index) => (
            <Bubble
              key={index}
              role={turn.role}
              content={turn.content}
              mode={mode}
              sources={turn.sources}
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
          <Bubble role="assistant" content={thread.streaming} mode={mode} streaming />
        )}
        {running && !thread.streaming && <Thinking scope={scope} />}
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
        {/* A switch, because the choice is one thing being on or off: may the
            model add what it knows, or is it held to the notes? It sits on the
            composer's shoulder because it governs the next answer, as the scope
            in the footer does — and at 280px the two cannot share one line
            without one of them turning into an ellipsis. */}
        <div className="flex items-center justify-end">
          <AiModeSwitch
            label={t('ai.askModeSwitch')}
            ariaLabel={`${t('ai.askMode')}: ${t(`ai.askMode${knowledge ? 'Knowledge' : 'Note'}`)}`}
            title={t(`ai.askIntro_${mode}`)}
            checked={knowledge}
            disabled={running}
            onChange={(next) => setAskMode(next ? 'knowledge' : 'note')}
          />
        </div>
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
          stopLabel={t('ai.cancel')}
          scope={scopeControl}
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
 * student spends looking at it. The same grammar as the agent's: a title, four
 * facts, then the things one click starts. The facts follow the controls, so
 * changing the scope or the knowledge switch changes what the panel promises.
 */
function EmptyState({
  mode,
  scope,
  disabled,
  onAsk,
}: {
  mode: AskMode;
  scope: AskScope;
  disabled: boolean;
  onAsk(question: string): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3.5 px-0.5 pt-1">
      <PanelIntro
        icon={Sparkles}
        title={t('ai.askEmptyTitle')}
        facts={[
          t(`ai.askFacts.scope_${scope}`),
          t(`ai.askFacts.mode_${mode}`),
          t('ai.askFacts.cites'),
          t('ai.askFacts.writesNothing'),
        ]}
      />
      {/* The strip says *that* it searches; this says what that means —
          another note may be used, and the answer will name it. At note scope
          it promises nothing, because nothing is searched. */}
      {scope !== 'note' && (
        <p className="-mt-1.5 rounded-nb-xs bg-[var(--nb-inset-surface)] px-2 py-1.5 text-[10.5px] leading-relaxed text-nb-text-3">
          {t(`ai.askScopeHint_${scope}`)}
        </p>
      )}
      <section>
        <Eyebrow>{t('ai.askStartersHeading')}</Eyebrow>
        <ul className="mt-1.5 flex flex-col gap-1.5">
          {STARTERS.map(({ key, icon }) => (
            <li key={key}>
              <StarterCard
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
      <p className="px-0.5 text-[11px] leading-relaxed text-nb-text-3">
        {t('ai.askOrType')}
      </p>
    </div>
  );
}

function Thinking({ scope }: { scope: AskScope }) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="rounded-nb-sm border border-[var(--nb-divider)] bg-[var(--nb-paper)] px-3 py-2.5"
    >
      <WaitingLine>
        {t(scope === 'note' ? 'ai.askThinking' : 'ai.askSearching')}
      </WaitingLine>
    </div>
  );
}

function Bubble({
  role,
  content,
  mode,
  streaming = false,
  sources,
  droppedCount,
  onOpenSource,
  onSave,
}: {
  role: 'user' | 'assistant';
  content: string;
  /** The thread's grounding, which every answer in it shares. */
  mode: AskMode;
  streaming?: boolean;
  sources?: AskTurn['sources'];
  droppedCount?: number;
  onOpenSource?(noteId: string): void;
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
        <p className="max-w-[88%] whitespace-pre-wrap break-words rounded-nb-sm rounded-br-[4px] bg-[var(--nb-accent-soft)] px-2.5 py-2 text-[12.5px] leading-relaxed text-[var(--nb-accent)]">
          {content}
        </p>
      </div>
    );
  }

  const citations = sources && sources.length > 1 ? sources : undefined;

  return (
    <div className="rounded-nb-sm border border-[var(--nb-divider)] bg-[var(--nb-paper)] px-3 py-2.5">
      {/* The answer's heading says what it may rest on, in the agent's section
          shape: an eyebrow on the left, a state chip on the right. */}
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1 text-[var(--nb-accent)]">
          <Sparkles size={10} aria-hidden />
          <Eyebrow>{t('ai.answerHeading')}</Eyebrow>
        </span>
        {streaming ? (
          <WaitingLine>{t('ai.writing')}</WaitingLine>
        ) : (
          <span className="shrink-0 rounded-full bg-[var(--nb-hover)] px-1.5 py-0.5 text-[10px] text-nb-text-3">
            {t(`ai.askMode${mode === 'knowledge' ? 'Knowledge' : 'Note'}`)}
          </span>
        )}
      </div>
      <AiRichText markdown={content} />

      {/* One footer for both — where the answer came from, and what you can do
          with it. They were two stacked rows, the citations always open, which
          in a 280px pane put more chrome under a short answer than the answer
          itself took. `items-start` keeps the actions on the disclosure's line
          when the citation list opens underneath it. */}
      {(citations || onSave) && (
        <div className="mt-2 flex items-start gap-1 border-t border-[var(--nb-divider)] pt-1.5">
          {citations ? (
            <Sources
              sources={citations}
              droppedCount={droppedCount ?? 0}
              onOpen={onOpenSource}
            />
          ) : (
            <span className="flex-1" />
          )}
          {onSave && (
            <>
              <BubbleAction
                icon={copied ? Check : Copy}
                label={copied ? t('common.copied') : t('common.copy')}
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(content)
                    .then(() => setCopied(true));
                }}
              />
              <BubbleAction
                icon={StickyNote}
                label={t('ai.saveAsNote')}
                onClick={onSave}
              />
            </>
          )}
        </div>
      )}
    </div>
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
  onOpen?(noteId: string): void;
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
          'inline-flex h-6 max-w-full items-center gap-1 rounded-nb-xs pr-1.5',
          'text-[11px] text-nb-text-3',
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
                onClick={() => onOpen?.(source.noteId)}
                title={source.truncated ? t('ai.askSourceTruncatedHint') : source.title}
                className={cn(
                  'flex w-full items-center gap-1.5 rounded-nb-xs px-1 py-1',
                  'text-left text-[11px] text-nb-text-2',
                  'transition-colors duration-[var(--nb-t-fast)]',
                  'hover:bg-[var(--nb-hover)] hover:text-nb-text',
                )}
              >
                <FileText size={11} aria-hidden className="shrink-0 text-nb-text-3" />
                <span className="truncate">{source.title}</span>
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
        'grid size-6 shrink-0 place-items-center rounded-nb-xs text-nb-text-3',
        'transition-colors duration-[var(--nb-t-fast)]',
        'hover:bg-[var(--nb-hover)] hover:text-nb-text focus-visible:text-nb-text',
      )}
    >
      <Icon size={12} aria-hidden />
    </button>
  );
}
