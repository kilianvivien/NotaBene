/**
 * The agent half of the inspector's AI tab.
 *
 * It replaced a 680px modal, and the move cost the run its walls: the app is
 * live while the agent works, so three things had to change rather than be
 * ported. The run now outlives its panel — closing the inspector, opening
 * another note, or switching the Agent switch off leaves it running, and only
 * Stop cancels. Progress is read from `agentStore` and `aiStore` rather than
 * from local state, so coming back mid-run shows the run and not a blank
 * composer. And the review gate had to survive a 280px column: the plan, the
 * scope and the sentence saying when the agent gives up are still on screen
 * before the button that starts it, because a gate you scroll past is not one.
 *
 * Nothing here talks in tool names or JSON — see `agentLanguage.ts` for why the
 * audit record and the sentence a student reads are not the same string.
 */
import {
  AlertCircle,
  AudioLines,
  Bot,
  Check,
  ChevronRight,
  CornerDownRight,
  FileClock,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChoiceGroup, GlassButton, GlassPopupButton } from '@/components/glass';
import type { AskScope } from '@/lib/ai';
import type { AgentSkillId } from '@/lib/ai/agentSkills';
import {
  answerAgentQuestionCommand,
  applyAgentChangesetCommand,
  discardAgentChangesetCommand,
  planAgentCommand,
  planAgentSkillCommand,
  runAgentCommand,
  runAppCommand,
  undoAgentRunCommand,
} from '@/lib/commands';
import { summarizeChangeset } from '@/lib/commands/agentChangeset';
// The same test the command layer applies before it accepts "done", so the
// live line can say the agent is wrapping up rather than looking for work.
import { missingSuccessfulPlanTools } from '@/lib/commands/agentCommands';
import { tagLabel } from '@/lib/notes/tagLabel';
import { TAG_NAMESPACES, type TagNamespace } from '@/lib/schema';
import type { AgentRunRecord, AgentScope } from '@/lib/schema';
import { useAgentStore } from '@/lib/state/agentStore';
import { beginRun, cancelRun, endRun, useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLecturePlaybackStore } from '@/lib/state/lecturePlaybackStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useUiStore } from '@/lib/state/uiStore';
import { cn } from '@/lib/utils/cn';
import { aiErrorMessage } from './aiErrorMessage';
import { AiComposer, AiModeTabs, Eyebrow, PanelIntro, WaitingLine } from './AiPanelParts';
import { SkillCards, SkillSetup, type SkillStart } from './AgentSkills';
import { SKILL_ICONS } from './skillIcons';
import {
  agentErrorText,
  callOutcome,
  budgetShare,
  limitsSentence,
  planStepTitles,
  planText,
  toolLabel,
  userFacingAgentText,
} from './agentLanguage';
import { SCOPE_ICONS } from './scopeIcons';
import { useAiAvailability } from './useAiAvailability';

/** What is worth offering, per view. A student looking at their to-do list is
 * not there to file notes into courses, and an example of work they did not
 * come to do reads as a feature that does not know where it is. The skills
 * (plan §5 item 6) took the place of the typed "tidy" starter. */
const SKILLS = ['afterLecture', 'prepareExam', 'tidyCourse'] as const;
const TASK_SKILLS = ['prepareExam'] as const;
const SUGGESTIONS = ['recap', 'tag'] as const;
const TASK_SUGGESTIONS = ['plan', 'catchUp', 'fromNotes'] as const;

export function AgentPanel({
  noteId,
  /** Set where Ask is not an option — the Tasks view has no open note, so the
   * AI tab there *is* the agent and a switch out of it leads nowhere. */
  agentOnly = false,
}: {
  noteId: string | null;
  agentOnly?: boolean;
}) {
  const { t } = useTranslation();
  const note = useEditorStore((state) => state.note);
  const selection = useUiStore((state) => state.multiSelection);
  const scope = useAiStore((state) => state.askScope);
  const setScope = useAiStore((state) => state.setAskScope);
  const setAgentMode = useAiStore((state) => state.setAgentMode);
  const busy = useAiStore((state) => state.running) === 'agent';
  const run = useAgentStore((state) =>
    state.runs.find((entry) => entry.id === state.activeRunId),
  );
  const availability = useAiAvailability('agent');

  const [instruction, setInstruction] = useState('');
  const [undoing, setUndoing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [requiredScope, setRequiredScope] = useState<'library' | null>(null);
  /** A skill picked and not yet started: its setup card replaces the list. */
  const [skill, setSkill] = useState<AgentSkillId | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  // A task written elsewhere — the graph's "link these mentions" — lands in
  // the composer, not in a run: the student reads it, changes it if they
  // like, and asks for the plan themselves.
  const draft = useUiStore((state) => state.agentDraft);
  useEffect(() => {
    if (draft === null) return;
    setInstruction(draft);
    useUiStore.getState().setAgentDraft(null);
    composerRef.current?.focus();
  }, [draft]);

  // Derived rather than held: a run survives this component, so local `planning`
  // and `running` flags would come back false after a remount while the agent
  // was still working.
  const planning = busy && !run;
  const running = busy && run?.status === 'running';

  const courseId = note?.courseId ?? null;
  const selected = selection.length > 1 ? selection : null;

  /**
   * What the run will *actually* be scoped to.
   *
   * The scope control is shared with Ask, where "this note" always means
   * something because Ask cannot open without a note. The agent can — the
   * shortcut works from an empty editor — and a popup reading "This note" over
   * a run the executor would widen to the whole library is the one lie this
   * surface must not tell. Both the control and the plan request read this.
   */
  // `linked` is Ask's alone — a reading scope. For a run that edits, it means
  // the note it started from.
  const asked: AskScope = scope === 'linked' ? 'note' : scope;
  const effective: AskScope =
    (asked === 'note' && !noteId && !selected) || (asked === 'course' && !courseId)
      ? 'library'
      : asked;

  /**
   * Plan a new task, or continue one. A plan that needs no review — a small
   * task, or any follow-up — runs at once, in the same busy session, so the
   * student sees one continuous piece of work rather than a gate to click.
   */
  async function start(text: string, followUpTo?: string) {
    const asked = text.trim();
    if (!asked) return;
    setError('');
    setRequiredScope(null);
    if (followUpTo) useAgentStore.getState().setActiveRun(null);
    const signal = beginRun('agent');
    const response = await planAgentCommand(
      {
        instruction: asked,
        scope: agentScope(effective, noteId, selected, courseId),
        followUpTo,
      },
      { signal },
    );
    if (response.ok) {
      setInstruction('');
      if (response.value.reviewed === false && !signal.aborted) {
        const ran = await runAgentCommand(response.value.id, { signal });
        if (!ran.ok) showRunFailure(ran, response.value.id);
      }
      endRun('agent', signal);
      return;
    }
    endRun('agent', signal);
    if (followUpTo) useAgentStore.getState().setActiveRun(followUpTo);
    if (!response.ok && response.code !== 'cancelled') {
      if (response.code === 'scope_denied' && requiresLibrary(response.details)) {
        setRequiredScope('library');
        setError(t('agent.scopeRequiredLibrary'));
        return;
      }
      setError(
        response.code === 'not_supported'
          ? aiErrorMessage(response, t)
          : (agentErrorText(response.message) ?? t('agent.errorFallback')),
      );
    }
  }

  /** A skill has its plan already: no planning call, and the same rule as a
   * typed plan decides whether it waits for review. */
  async function startSkill(start: SkillStart) {
    setError('');
    setRequiredScope(null);
    const signal = beginRun('agent');
    const response = await planAgentSkillCommand(start);
    if (!response.ok) {
      endRun('agent', signal);
      if (response.code !== 'cancelled') {
        setError(
          response.code === 'not_supported'
            ? aiErrorMessage(response, t)
            : (agentErrorText(response.message) ?? t('agent.errorFallback')),
        );
      }
      return;
    }
    setSkill(null);
    if (response.value.reviewed === false && !signal.aborted) {
      const ran = await runAgentCommand(response.value.id, { signal });
      if (!ran.ok) showRunFailure(ran, response.value.id);
    }
    endRun('agent', signal);
  }

  async function execute() {
    if (!run) return;
    setError('');
    const signal = beginRun('agent');
    const response = await runAgentCommand(run.id, { signal });
    endRun('agent', signal);
    if (!response.ok) showRunFailure(response, run.id);
  }

  /** A run that failed says so in its own Result box; repeating it below in
   * red said the same sentence twice. Only a failure the run did not record
   * — no provider, a conflict — needs the panel's alert. */
  function showRunFailure(response: { code: string; message: string }, runId: string) {
    if (response.code === 'cancelled') return;
    const recorded = useAgentStore.getState().runs.find((entry) => entry.id === runId)?.error;
    if (recorded) return;
    setError(agentErrorText(response.message) ?? t('agent.errorFallback'));
  }

  async function undo() {
    if (!run) return;
    setUndoing(true);
    setError('');
    const response = await undoAgentRunCommand(run.id);
    setUndoing(false);
    if (!response.ok) {
      setError(agentErrorText(response.message) ?? t('agent.errorFallback'));
    } else await useLibraryStore.getState().refreshCurrentView();
  }

  async function applyChanges() {
    if (!run) return;
    setApplying(true);
    setError('');
    const response = await applyAgentChangesetCommand(run.id);
    setApplying(false);
    if (!response.ok) setError(agentErrorText(response.message) ?? t('agent.errorFallback'));
  }

  function discardChanges() {
    if (!run) return;
    const response = discardAgentChangesetCommand(run.id);
    if (!response.ok) setError(agentErrorText(response.message) ?? t('agent.errorFallback'));
  }

  /** Back to the composer. `keep` carries the wording over, which is what
   * "change the task" means — the plan was nearly right. */
  function reset(keep: boolean) {
    useAgentStore.getState().setActiveRun(null);
    setInstruction(keep && run ? run.instruction : '');
    setError('');
    setRequiredScope(null);
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  async function openTouchedNote(touched: AgentRunRecord['touchedNotes'][number]) {
    const ui = useUiStore.getState();
    ui.requestVersionSnapshot(touched.snapshotId);
    ui.selectNote(touched.noteId);
    await useEditorStore.getState().openNote(touched.noteId);
    ui.setInspectorTab(touched.snapshotId ? 'versions' : 'info');
  }

  // The scope belongs to the job being written, so it sits in the composer.
  const scopeControl = (
    <GlassPopupButton<AskScope>
      label={t('agent.scope')}
      value={effective}
      onChange={(next) => {
        setScope(next);
        if (next === 'library') {
          setRequiredScope(null);
          setError('');
        }
      }}
      disabled={running || planning}
      icon={SCOPE_ICONS[effective]}
      className="shrink"
      options={[
        {
          value: 'note',
          // "This note" widens to the bulk selection when there is one, the
          // way every other action in the app already does.
          label: selected
            ? t('agent.scopeSelection', { count: selected.length })
            : t('ai.askScopeNote'),
          disabled: !noteId && !selected,
        },
        {
          value: 'course',
          label: t('ai.askScopeCourse'),
          disabled: !courseId,
          title: courseId ? undefined : t('ai.askScopeCourseDisabled'),
        },
        { value: 'library', label: t('ai.askScopeLibrary') },
      ]}
    />
  );

  return (
    <div data-agent-panel className="flex min-h-0 flex-1 flex-col gap-2.5">
      {(!agentOnly || (run && !running)) && (
        <div className="flex min-h-7 items-center gap-1">
          {!agentOnly && (
            <AiModeTabs agent disabled={busy} onChange={() => setAgentMode(false)} />
          )}
          {run && !running && (
            <button
              type="button"
              aria-label={t('agent.newTask')}
              title={t('agent.newTask')}
              onClick={() => reset(false)}
              className="ml-auto grid size-7 shrink-0 place-items-center rounded-nb-xs text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text-2"
            >
              <Plus size={13} aria-hidden />
            </button>
          )}
        </div>
      )}

      <div className="-mx-0.5 min-h-0 flex-1 space-y-2.5 overflow-y-auto px-0.5">
        {run ? (
          <RunView run={run} running={running} onOpenNote={openTouchedNote} />
        ) : planning ? (
          // The spinner is in the send button, which is 7px of motion at the
          // bottom of an otherwise unchanged panel. Say what it is doing.
          // Ask's "reading the note" card, in the same place and shape.
          <div
            role="status"
            className="rounded-nb-sm border border-[var(--nb-divider)] bg-[var(--nb-paper)] px-3 py-2.5"
          >
            <WaitingLine>{t('agent.planning')}</WaitingLine>
          </div>
        ) : skill ? (
          <SkillSetup
            key={skill}
            skill={skill}
            noteId={noteId}
            noteTitle={note?.title || t('editor.untitled')}
            courseId={courseId}
            disabled={!availability.available}
            starting={busy}
            onBack={() => setSkill(null)}
            onStart={(start) => void startSkill(start)}
          />
        ) : (
          <EmptyState
            disabled={!availability.available}
            taskContext={agentOnly}
            noteId={noteId}
            onPickSkill={setSkill}
            onPick={(text) => {
              setInstruction(text);
              composerRef.current?.focus();
            }}
          />
        )}
        {error && (
          <div
            role="alert"
            className="rounded-nb-xs bg-[color-mix(in_srgb,var(--nb-danger)_10%,transparent)] px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--nb-danger)]"
          >
            <p>{error}</p>
            {requiredScope === 'library' && (
              <button
                type="button"
                onClick={() => {
                  setScope('library');
                  setRequiredScope(null);
                  setError('');
                  window.setTimeout(() => composerRef.current?.focus(), 0);
                }}
                className="mt-1.5 rounded-nb-xs bg-[var(--nb-paper)] px-2 py-1 font-medium text-[var(--nb-accent)] transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)]"
              >
                {t('agent.useLibraryScope')}
              </button>
            )}
          </div>
        )}
      </div>

      {run ? (
        <>
          <RunActions
            run={run}
            running={running}
            undoing={undoing}
            applying={applying}
            canRun={availability.available}
            onRun={() => void execute()}
            onContinue={() => void start(t('agent.keepGoingInstruction'), run.id)}
            onStop={() => cancelRun('agent')}
            onUndo={() => void undo()}
            onEdit={() => reset(true)}
            onApply={() => void applyChanges()}
            onDiscard={discardChanges}
          />
          {run.status !== 'planned' &&
            run.status !== 'running' &&
            run.changeset?.state !== 'pending' && (
              <AiComposer
                inputRef={composerRef}
                feature="agent"
                value={instruction}
                disabled={!availability.available}
                placeholder={t('agent.followUpPlaceholder')}
                label={t('agent.followUp')}
                submitLabel={t('agent.planFollowUp')}
                stopLabel={t('agent.stop')}
                onChange={setInstruction}
                onSubmit={() => void start(instruction, run.id)}
                onStop={() => cancelRun('agent')}
              />
            )}
        </>
      ) : (
        <AiComposer
          inputRef={composerRef}
          feature="agent"
          value={instruction}
          disabled={!availability.available || planning}
          busy={planning}
          placeholder={t('agent.placeholder')}
          label={t('agent.title')}
          submitLabel={t('agent.makePlan')}
          stopLabel={t('agent.stop')}
          scope={scopeControl}
          onChange={setInstruction}
          onSubmit={() => void start(instruction)}
          onStop={() => cancelRun('agent')}
        />
      )}
    </div>
  );
}

function requiresLibrary(details: unknown): boolean {
  return (
    typeof details === 'object' &&
    details !== null &&
    'requiredScope' in details &&
    details.requiredScope === 'library'
  );
}

/** Which notes the run may touch. The three-way Ask scope maps onto the agent's
 * own scopes; a bulk selection takes over "this note" because that is what the
 * student has in front of them. */
function agentScope(
  scope: AskScope,
  noteId: string | null,
  selected: string[] | null,
  courseId: string | null,
): AgentScope {
  if (scope === 'library') return { kind: 'library' };
  if (scope === 'course' && courseId) return { kind: 'course', courseId };
  const noteIds = selected ?? (noteId ? [noteId] : []);
  return noteIds.length ? { kind: 'selection', noteIds } : { kind: 'library' };
}

function EmptyState({
  disabled,
  taskContext,
  noteId,
  onPickSkill,
  onPick,
}: {
  disabled: boolean;
  /** The Tasks view, where the work in front of the student is a deadline. */
  taskContext: boolean;
  noteId: string | null;
  onPickSkill(skill: AgentSkillId): void;
  onPick(instruction: string): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3.5 px-0.5 pt-1">
      {/* How a job goes, in four facts, where the panel used to say "nothing
          changes until you approve it" — untrue since small jobs began to run
          at once. */}
      <PanelIntro
        icon={Bot}
        title={t('agent.emptyTitle')}
        facts={(['plan', 'check', 'run', 'undo'] as const).map((step) =>
          t(`agent.flow.${step}`),
        )}
      />

      <section>
        <Eyebrow>{t('agent.skills.heading')}</Eyebrow>
        <div className="mt-1.5">
          <SkillCards
            skills={taskContext ? TASK_SKILLS : SKILLS}
            noteId={noteId}
            disabled={disabled}
            onPick={onPickSkill}
          />
        </div>
      </section>

      <section>
        <Eyebrow>{t('agent.skills.orType')}</Eyebrow>
        <ul className="mt-1 flex flex-col">
          {(taskContext ? TASK_SUGGESTIONS : SUGGESTIONS).map((key) => {
            const suggestion = t(`agent.suggestion_${key}`);
            return (
              <li key={key}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onPick(suggestion)}
                  className={cn(
                    'flex w-full items-start gap-1.5 rounded-nb-xs px-1.5 py-1 text-left',
                    'text-[11.5px] leading-snug text-nb-text-2',
                    'transition-colors duration-[var(--nb-t-fast)]',
                    'hover:bg-[var(--nb-hover)] hover:text-nb-text',
                    'disabled:pointer-events-none disabled:opacity-50',
                  )}
                >
                  <CornerDownRight
                    size={11}
                    aria-hidden
                    className="mt-[2px] shrink-0 text-nb-text-3"
                  />
                  {suggestion}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function RunView({
  run,
  running,
  onOpenNote,
}: {
  run: AgentRunRecord;
  running: boolean;
  onOpenNote(touched: AgentRunRecord['touchedNotes'][number]): void;
}) {
  const { t } = useTranslation();
  const planSummary = userFacingAgentText(planText(run.plan, run.plan.summary));
  // An unreviewed plan is about to run; showing it as a gate for that instant
  // would flash a button nobody needs to press.
  const gate = run.status === 'planned' && run.reviewed !== false;
  // A follow-up has no plan of its own — its instruction is the whole of it.
  const direct = run.plan.steps.every((step) => step.expectedTools.length === 0);
  // Between two calls the run is waiting on the model, and nothing in the list
  // moves. Saying so is what separates "still working" from "stuck" — without
  // it, a finished-looking list over a Stop button read as a run that had
  // already ended.
  const waiting =
    running && !run.pendingQuestion && !run.calls.some((call) => call.status === 'running');

  const steps = (
    <ol className="space-y-1.5">
      {run.plan.steps.map((step, index) => {
        const titles = planStepTitles(run.plan, step);
        const description = userFacingAgentText(planText(run.plan, step.description));
        return (
          <li key={index} className="flex gap-1.5 text-[11.5px] leading-relaxed">
            <span className="mt-[3px] grid size-[15px] shrink-0 place-items-center rounded-full bg-[var(--nb-hover)] text-[9px] text-nb-text-3">
              {index + 1}
            </span>
            <span className="min-w-0 text-nb-text-2">
              {description}
              {titles.length > 0 && (
                <span className="ml-1 text-[10.5px] text-nb-text-3">
                  {titles.map((title) => `“${title}”`).join(' · ')}
                </span>
              )}
              {gate && step.expectedTools.length > 0 && (
                <span className="ml-1 text-[10.5px] text-nb-text-3">
                  {step.expectedTools.map((tool) => toolLabel(tool, t)).join(' · ')}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );

  return (
    <>
      {gate ? (
        <section className="rounded-nb-sm border border-[var(--nb-divider)] bg-[var(--nb-paper)] px-3 py-2.5">
          {run.skill ? (
            <SkillHeading skill={run.skill} />
          ) : (
            <>
              <Eyebrow>{t(run.parentRunId ? 'agent.followUp' : 'agent.asked')}</Eyebrow>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-nb-text-3">
                {run.instruction}
              </p>
            </>
          )}
          <p className="mt-2 text-[10.5px] leading-relaxed text-nb-text-3">
            {t('agent.reviewWhy')}
          </p>

          <p className="mt-2.5 text-[12.5px] font-semibold leading-snug">
            {planSummary ?? t('agent.planFallback')}
          </p>
          <div className="mt-2">{steps}</div>

          {/* The ceilings, as a sentence. They were a four-column grid of numbers
              headed "Token ceiling", which is a unit nobody outside this file
              thinks in. What a run actually spends is `RunMeter`'s, once it runs. */}
          <p className="mt-2.5 rounded-nb-xs bg-[var(--nb-inset-surface)] px-2 py-1.5 text-[10.5px] leading-relaxed text-nb-text-3">
            {limitsSentence(run, t)}
          </p>
          {/* On the gate, so a plan's origin is legible: a step the student did
              not ask for may have come from a convention they set weeks ago. */}
          {run.standingInstructions && (
            <details className="mt-2 text-[10.5px] leading-relaxed text-nb-text-3">
              <summary className="cursor-pointer">
                {t('agent.instructions.applied')}
              </summary>
              <p className="mt-1 whitespace-pre-wrap rounded-nb-xs bg-[var(--nb-inset-surface)] px-2 py-1.5">
                {run.standingInstructions}
              </p>
              <button
                type="button"
                className="mt-1 text-[var(--nb-accent)] underline-offset-2 hover:underline"
                onClick={() => {
                  useUiStore.getState().setSettingsTab('agent');
                  useUiStore.getState().setSettingsOpen(true);
                }}
              >
                {t('agent.instructions.edit')}
              </button>
            </details>
          )}
        </section>
      ) : (
        // Once the plan was approved it is context, not a decision: what was
        // asked, and the plan's steps ticking off as their work succeeds — the
        // calls themselves are the detail below.
        <section className="px-1">
          {run.skill ? (
            <SkillHeading skill={run.skill} />
          ) : (
            <p
              className={cn(
                'line-clamp-2 leading-relaxed',
                direct
                  ? 'text-[12px] font-semibold text-nb-text'
                  : 'text-[11.5px] text-nb-text-3',
              )}
              title={run.instruction}
            >
              {run.instruction}
            </p>
          )}
          {!direct && (
            <>
              <p className="mt-1 text-[12px] font-semibold leading-snug">
                {planSummary ?? t('agent.planFallback')}
              </p>
              <PlanProgress run={run} running={running} />
            </>
          )}
        </section>
      )}

      {running && run.pendingQuestion && <QuestionCard run={run} />}

      {!gate && (
        <section>
          <details open={running || direct || undefined} className="group/activity">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-1 [&::-webkit-details-marker]:hidden">
              <span className="flex items-center gap-1">
                <ChevronRight
                  size={10}
                  aria-hidden
                  className="text-nb-text-3 transition-transform duration-[var(--nb-t-fast)] group-open/activity:rotate-90"
                />
                <Eyebrow>
                  {t(running ? 'agent.activityLive' : 'agent.activityDone')}
                </Eyebrow>
              </span>
              <StatusLabel status={run.status} />
            </summary>
            <ul className="mt-1 divide-y divide-[var(--nb-divider)] rounded-nb-sm border border-[var(--nb-divider)] bg-[var(--nb-paper)] empty:hidden">
              {run.calls.map((call) => (
                <CallRow key={call.id} call={call} run={run} />
              ))}
              {waiting && (
                <li role="status" className="px-2 py-1.5">
                  <WaitingLine>
                    {t(
                      run.calls.some((call) => call.status === 'succeeded') &&
                        !missingSuccessfulPlanTools(run.plan, run.calls).length
                        ? 'agent.finishing'
                        : 'agent.thinking',
                    )}
                  </WaitingLine>
                </li>
              )}
            </ul>
          </details>
          {(run.questions ?? []).length > 0 && (
            <ul className="mt-1.5 space-y-1">
              {(run.questions ?? []).map((entry, index) => (
                <li
                  key={index}
                  className="rounded-nb-xs border border-dashed border-[var(--nb-divider)] px-2 py-1.5 text-[11px] leading-relaxed"
                >
                  <p className="text-nb-text-2">{entry.question}</p>
                  <p className="mt-0.5 text-nb-text-3">
                    {t('agent.question.answered', { answer: entry.answer ?? '—' })}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <RunMeter run={run} />
        </section>
      )}

      {run.changeset && run.changeset.state !== 'staging' && (
        <ChangesetCard changeset={run.changeset} />
      )}

      {/* Not while running: a Result box under a live run is what made one look
          finished while the agent was still deciding whether it was. */}
      {!running && (run.summary || run.error || run.touchedNotes.length > 0) && (
        <section className="rounded-nb-sm bg-[var(--nb-inset-surface)] px-3 py-2.5">
          <Eyebrow>{t('agent.result')}</Eyebrow>
          {run.summary && (
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-nb-text-2">
              {userFacingAgentText(run.summary) ?? t('agent.resultFallback')}
            </p>
          )}
          {run.error && (
            <p className="mt-1 flex items-start gap-1.5 text-[11px] leading-relaxed text-[var(--nb-danger)]">
              <AlertCircle size={11} className="mt-0.5 shrink-0" aria-hidden />
              {agentErrorText(run.error) ?? t('agent.errorFallback')}
            </p>
          )}
          {run.skill === 'afterLecture' && run.status === 'completed' && (
            <ReviewHandOff run={run} />
          )}
          {run.touchedNotes.length > 0 && (
            <ul className="mt-1.5 flex flex-col gap-1">
              {run.touchedNotes.map((touched) => (
                <li key={touched.noteId}>
                  <button
                    type="button"
                    onClick={() => onOpenNote(touched)}
                    title={touched.snapshotId ? t('agent.openDiff') : t('agent.openNote')}
                    className={cn(
                      'flex w-full items-center gap-1.5 rounded-nb-xs px-1 py-1',
                      'text-left text-[11px] text-nb-text-2',
                      'transition-colors duration-[var(--nb-t-fast)]',
                      'hover:bg-[var(--nb-hover)] hover:text-[var(--nb-accent)]',
                    )}
                  >
                    <FileClock
                      size={11}
                      aria-hidden
                      className="shrink-0 text-nb-text-3"
                    />
                    <span className="truncate">
                      {touched.title || t('editor.untitled')}
                    </span>
                    <span className="ml-auto shrink-0 text-[10px] text-nb-text-3">
                      {touched.created ? t('agent.created') : t('agent.changed')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

/**
 * One call, on one line: what happened when it did ("Read “Journée
 * Outre-mer”"), what it was doing when it has not finished. The model's
 * rationale — usually a paragraph restating the plan step — is a click away;
 * as three lines under every call it filled the column with the plan twice.
 * An error stays visible, because it is the line the student needs.
 */
function CallRow({
  call,
  run,
}: {
  call: AgentRunRecord['calls'][number];
  run: AgentRunRecord;
}) {
  const { t } = useTranslation();
  const outcome = callOutcome(call, run, t);
  const rationale = userFacingAgentText(call.rationale);
  const callError = call.error
    ? (agentErrorText(call.error) ?? t('agent.stepErrorFallback'))
    : null;
  const line = outcome ?? toolLabel(call.tool, t);
  const head = (
    <>
      <span className="shrink-0 translate-y-[1px]">
        <CallIcon status={call.status} />
      </span>
      <span className="min-w-0 flex-1 truncate">{line}</span>
    </>
  );

  return (
    <li className="px-2 py-1.5 text-[11px] leading-snug text-nb-text-2">
      {rationale ? (
        <details className="group">
          <summary
            title={rationale}
            className="flex cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden"
          >
            {head}
            <ChevronRight
              size={10}
              aria-hidden
              className="shrink-0 text-nb-text-3 opacity-60 transition-transform duration-[var(--nb-t-fast)] group-open:rotate-90"
            />
          </summary>
          <p className="mt-1 pl-[17px] text-[10.5px] leading-relaxed text-nb-text-3">
            {rationale}
          </p>
        </details>
      ) : (
        <div className="flex items-center gap-1.5">{head}</div>
      )}
      {callError && (
        <p className="mt-0.5 pl-[17px] text-[10.5px] leading-relaxed text-[var(--nb-danger)]">
          {callError}
        </p>
      )}
    </li>
  );
}

/**
 * The question a running agent is waiting on (plan §3.2, item 3).
 *
 * The model's options are cards because each is a different outcome, and a
 * field below takes anything else — the model cannot know every answer a
 * student might give. The run's wall clock is paused meanwhile; Stop, below,
 * still cancels.
 */
function QuestionCard({ run }: { run: AgentRunRecord }) {
  const { t } = useTranslation();
  const question = run.pendingQuestion!;
  const [choice, setChoice] = useState('');
  const [typed, setTyped] = useState('');
  const answer = typed.trim() || choice;

  function send() {
    if (!answer) return;
    answerAgentQuestionCommand(run.id, answer);
    setChoice('');
    setTyped('');
  }

  return (
    <section
      aria-live="polite"
      className="rounded-nb-sm border border-[var(--nb-accent)] bg-[var(--nb-accent-soft)] px-3 py-2.5"
    >
      <Eyebrow>{t('agent.question.title')}</Eyebrow>
      <p className="mt-0.5 text-[12.5px] font-semibold leading-snug">
        {question.question}
      </p>
      {question.options.length > 0 && (
        <ChoiceGroup
          className="mt-2"
          label={question.question}
          value={choice}
          onChange={(value) => {
            setChoice(value);
            setTyped('');
          }}
          columns={1}
          options={question.options.map((option) => ({ value: option, title: option }))}
        />
      )}
      <textarea
        rows={2}
        value={typed}
        placeholder={t(
          question.options.length
            ? 'agent.question.otherPlaceholder'
            : 'agent.question.placeholder',
        )}
        aria-label={t('agent.question.placeholder')}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            send();
          }
        }}
        className="mt-2 w-full resize-none rounded-nb-xs border border-[var(--nb-divider)] bg-[var(--nb-paper)] px-2 py-1.5 text-[11.5px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]"
      />
      <div className="mt-1.5 flex justify-end">
        <GlassButton size="sm" variant="accent" disabled={!answer} onClick={send}>
          <Send size={12} aria-hidden /> {t('agent.question.send')}
        </GlassButton>
      </div>
    </section>
  );
}

/**
 * What a run set aside for review (plan §3.2 item 8), in the terms the student
 * decides in — *23 notes → Constitutional Law / Week 4, 6 archived* — never
 * as a list of calls. The buttons are in `RunActions`, outside the scroll.
 */
function ChangesetCard({
  changeset,
}: {
  changeset: NonNullable<AgentRunRecord['changeset']>;
}) {
  const { t } = useTranslation();
  const courses = useLibraryStore((state) => state.courses);
  const sections = useLibraryStore((state) => state.sections);
  const tags = useLibraryStore((state) => state.tags);
  const summary = summarizeChangeset(changeset.calls);
  const pending = changeset.state === 'pending';

  function destination(courseId: string | null, sectionId: string | null): string {
    if (!courseId) return t('sidebar.inbox');
    const course = courses.find((entry) => entry.id === courseId);
    if (!course) return t('agent.changeset.unknownDestination');
    const section = sectionId
      ? (sections[courseId] ?? []).find((entry) => entry.id === sectionId)
      : undefined;
    return section ? `${course.name} / ${section.name}` : course.name;
  }

  function addedTag(raw: string): string {
    const [maybeNamespace, ...rest] = raw.split(':');
    const namespace = TAG_NAMESPACES.includes(maybeNamespace as TagNamespace)
      ? (maybeNamespace as TagNamespace)
      : null;
    return tagLabel(
      namespace && rest.length ? { namespace, name: rest.join(':') } : { namespace: null, name: raw },
      t,
    ).full;
  }

  function removedTag(tagId: string): string {
    const tag = tags.find((entry) => entry.id === tagId);
    return tag ? tagLabel(tag, t).full : t('agent.changeset.unknownDestination');
  }

  const lines = [
    ...summary.moves.map((move) =>
      t('agent.changeset.move', {
        count: move.count,
        destination: destination(move.courseId, move.sectionId),
      }),
    ),
    ...summary.tagsAdded.map((entry) =>
      t('agent.changeset.tagAdded', { count: entry.count, tag: addedTag(entry.name) }),
    ),
    ...summary.tagsRemoved.map((entry) =>
      t('agent.changeset.tagRemoved', { count: entry.count, tag: removedTag(entry.tagId) }),
    ),
    ...(summary.archived ? [t('agent.changeset.archived', { count: summary.archived })] : []),
    ...(summary.unarchived
      ? [t('agent.changeset.unarchived', { count: summary.unarchived })]
      : []),
    ...(summary.trashed ? [t('agent.changeset.trashed', { count: summary.trashed })] : []),
  ];
  const skipped = changeset.skipped?.length ?? 0;

  return (
    <section
      aria-live="polite"
      className={cn(
        'rounded-nb-sm px-3 py-2.5',
        pending
          ? 'border border-[var(--nb-accent)] bg-[var(--nb-accent-soft)]'
          : 'border border-[var(--nb-divider)] bg-[var(--nb-paper)]',
      )}
    >
      <Eyebrow>{t('agent.changeset.title')}</Eyebrow>
      {pending && (
        <p className="mt-0.5 text-[11px] leading-relaxed text-nb-text-3">
          {t('agent.changeset.intro', { count: summary.notes })}
        </p>
      )}
      <ul className="mt-1.5 space-y-0.5 text-[11.5px] leading-relaxed text-nb-text-2">
        {lines.map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
      {!pending && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-nb-text-3">
          {t(
            changeset.state === 'applied'
              ? 'agent.changeset.applied'
              : 'agent.changeset.discarded',
          )}
          {skipped > 0 && ` ${t('agent.changeset.skipped', { count: skipped })}`}
        </p>
      )}
    </section>
  );
}

/** The buttons that replace the composer once a run exists. They sit where the
 * composer sat, outside the scroll area, so the thing you press next is never
 * below the fold. */
function RunActions({
  run,
  running,
  undoing,
  applying,
  canRun,
  onRun,
  onContinue,
  onStop,
  onUndo,
  onEdit,
  onApply,
  onDiscard,
}: {
  run: AgentRunRecord;
  running: boolean;
  undoing: boolean;
  applying: boolean;
  canRun: boolean;
  onRun(): void;
  onContinue(): void;
  onStop(): void;
  onUndo(): void;
  onEdit(): void;
  onApply(): void;
  onDiscard(): void;
}) {
  const { t } = useTranslation();
  const plannedRef = useRef<HTMLDivElement>(null);
  const planned = run.status === 'planned';
  // A plan that arrives is the next decision, so Return should be able to
  // make it — but only when the student is still here. Planning takes long
  // enough to go back to the note, and a plan that took the caret from the
  // editor would turn the next Return into "run it".
  useEffect(() => {
    if (!planned) return;
    const holder = plannedRef.current;
    const active = document.activeElement;
    const panel = holder?.closest('[data-agent-panel]');
    if (!holder || !(active === null || active === document.body || panel?.contains(active)))
      return;
    holder.querySelector<HTMLButtonElement>('[data-run-plan]:not(:disabled)')?.focus();
  }, [planned, run.id]);
  const canUndo =
    run.status !== 'planned' &&
    run.status !== 'running' &&
    run.status !== 'undone' &&
    (run.touchedNotes.length > 0 ||
      run.undoJournal.createdCourses.length > 0 ||
      run.undoJournal.createdSections.length > 0 ||
      run.undoJournal.createdTagIds.length > 0 ||
      run.undoJournal.tagsBeforeRename.length > 0);

  if (running) {
    return (
      <GlassButton size="sm" onClick={onStop} className="w-full justify-center">
        <Square size={11} aria-hidden />
        {t('agent.stop')}
      </GlassButton>
    );
  }

  if (run.status === 'planned') {
    if (run.reviewed === false) return null;
    return (
      <div ref={plannedRef} className="flex items-center gap-1.5">
        <GlassButton size="sm" variant="ghost" onClick={onEdit} className="shrink-0">
          {t('agent.changeTask')}
        </GlassButton>
        <GlassButton
          data-run-plan
          size="sm"
          variant="accent"
          disabled={!canRun}
          onClick={onRun}
          className="min-w-0 flex-1 justify-center"
        >
          <Sparkles size={11} aria-hidden />
          {t('agent.runPlan')}
        </GlassButton>
      </div>
    );
  }

  // The changeset is the decision in front of the student; undo of whatever
  // else the run wrote stays available after it, not instead of it.
  if (run.changeset?.state === 'pending') {
    return (
      <div className="flex items-center gap-1.5">
        <GlassButton
          size="sm"
          variant="ghost"
          disabled={applying}
          onClick={onDiscard}
          className="shrink-0"
        >
          {t('agent.changeset.cancel')}
        </GlassButton>
        <GlassButton
          size="sm"
          variant="accent"
          disabled={applying}
          onClick={onApply}
          className="min-w-0 flex-1 justify-center"
        >
          {applying ? (
            <Loader2 size={11} className="animate-spin" />
          ) : (
            <Check size={11} aria-hidden />
          )}
          {applying ? t('agent.changeset.applying') : t('agent.changeset.apply')}
        </GlassButton>
      </div>
    );
  }

  // A run stopped at a ceiling is unfinished work, not a failure: the next
  // step is to carry on with a fresh allowance, from where it stopped.
  const keepGoing = run.stoppedAt && run.status === 'failed' && (
    <GlassButton
      size="sm"
      variant="accent"
      disabled={!canRun}
      onClick={onContinue}
      className="min-w-0 flex-1 justify-center"
    >
      <Play size={11} aria-hidden />
      {t('agent.keepGoing')}
    </GlassButton>
  );

  if (!canUndo) return keepGoing ? <div className="flex">{keepGoing}</div> : null;

  const undoButton = (
    <GlassButton
      size="sm"
      variant={keepGoing ? 'ghost' : 'default'}
      disabled={undoing}
      onClick={onUndo}
      className={keepGoing ? 'shrink-0' : 'w-full justify-center'}
    >
      {undoing ? (
        <Loader2 size={11} className="animate-spin" />
      ) : (
        <RotateCcw size={11} aria-hidden />
      )}
      {undoing ? t('agent.undoing') : t('agent.undoRun')}
    </GlassButton>
  );
  return keepGoing ? (
    <div className="flex items-center gap-1.5">
      {undoButton}
      {keepGoing}
    </div>
  ) : (
    undoButton
  );
}

/**
 * How much of the run's allowance is spent, as a bar and a sentence. Shown
 * while it runs so a long run's end is no surprise, and after it ends so a
 * run stopped by its ceiling says why at a glance. The tokens are the
 * provider's own count where it reports one.
 */
function RunMeter({ run }: { run: AgentRunRecord }) {
  const { t } = useTranslation();
  if (!run.calls.length && !run.tokensUsed) return null;
  const share = budgetShare(run);
  const percent = Math.round(share * 100);
  return (
    <div className="mt-1.5 px-1">
      <div
        role="meter"
        aria-label={t('agent.meter.label')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-[3px] overflow-hidden rounded-full bg-[var(--nb-hover)]"
      >
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-[var(--nb-t-fast)]',
            share >= 0.85 ? 'bg-[var(--nb-danger)]' : 'bg-[var(--nb-accent)]',
          )}
          style={{ width: `${Math.max(2, percent)}%` }}
        />
      </div>
      <p className="mt-1 text-[10px] text-nb-text-3">
        {t('agent.meter.actions', { count: run.calls.length })} ·{' '}
        {t('agent.meter.share', { percent })}
      </p>
    </div>
  );
}

/** A skill run is named by its skill: its `instruction` is the procedure the
 * model follows, in English, and not something the student wrote. */
function SkillHeading({ skill }: { skill: AgentSkillId }) {
  const { t } = useTranslation();
  const Icon = SKILL_ICONS[skill];
  return (
    <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-nb-text-2">
      <Icon size={12} aria-hidden className="shrink-0 text-[var(--nb-accent)]" />
      {t(`agent.skills.${skill}.name`)}
    </p>
  );
}

/**
 * The plan as a checklist that fills in. A step is done once every tool it
 * promised has succeeded at least once — the same test the completion audit
 * applies — and, while the run works, the first step not yet done is the one
 * under way. A finished run ticks everything it did not report as failed:
 * a step it found unnecessary is part of a run that succeeded.
 */
function PlanProgress({ run, running }: { run: AgentRunRecord; running: boolean }) {
  const { t } = useTranslation();
  const succeeded = new Set(
    run.calls.filter((call) => call.status === 'succeeded').map((call) => call.tool),
  );
  const done = run.plan.steps.map(
    (step) =>
      run.status === 'completed' ||
      (step.expectedTools.length > 0 &&
        step.expectedTools.every((tool) => succeeded.has(tool))),
  );
  const current = running ? done.findIndex((value) => !value) : -1;
  return (
    <ol
      className="mt-1.5 space-y-1"
      aria-label={t('agent.planSteps', { count: run.plan.steps.length })}
    >
      {run.plan.steps.map((step, index) => {
        const state = done[index] ? 'done' : index === current ? 'current' : 'pending';
        return (
          <li
            key={index}
            data-state={state}
            className="flex gap-1.5 text-[11.5px] leading-relaxed"
          >
            <span
              aria-hidden
              className={cn(
                'mt-[3px] grid size-[15px] shrink-0 place-items-center rounded-full text-[9px]',
                state === 'done' &&
                  'bg-[var(--nb-accent)] text-[var(--nb-text-on-accent)]',
                state === 'current' &&
                  'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]',
                state === 'pending' && 'bg-[var(--nb-hover)] text-nb-text-3',
              )}
            >
              {state === 'done' ? (
                <Check size={9} strokeWidth={3} />
              ) : state === 'current' ? (
                <Loader2 size={9} className="animate-spin" />
              ) : (
                index + 1
              )}
            </span>
            <span
              className={cn(
                'min-w-0',
                state === 'pending' ? 'text-nb-text-3' : 'text-nb-text-2',
              )}
            >
              {userFacingAgentText(planText(run.plan, step.description))}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** *After the lecture* ends where the review begins: the button is the step
 * the skill cannot take itself, because the review is not a tool. Shown only
 * when the player found a recording on that note. */
function ReviewHandOff({ run }: { run: AgentRunRecord }) {
  const { t } = useTranslation();
  const noteId = run.scope.kind === 'selection' ? run.scope.noteIds[0] : undefined;
  const ready = useLecturePlaybackStore(
    (state) => !!noteId && state.noteId === noteId && state.recordings.length > 0,
  );
  const open = useEditorStore((state) => state.note?.id === noteId);
  if (!ready || !open) return null;
  return (
    <GlassButton
      size="sm"
      variant="accent"
      onClick={() => void runAppCommand('lecture.review')}
      className="mt-2 w-full justify-center"
    >
      <AudioLines size={11} aria-hidden />
      {t('agent.skills.openReview')}
    </GlassButton>
  );
}

function StatusLabel({ status }: { status: AgentRunRecord['status'] }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--nb-hover)] px-1.5 py-0.5 text-[10px] text-nb-text-3">
      {status === 'running' && <Loader2 size={9} className="animate-spin" />}
      {t(`agent.status_${status}`)}
    </span>
  );
}

function CallIcon({ status }: { status: AgentRunRecord['calls'][number]['status'] }) {
  if (status === 'running')
    return <Loader2 size={11} className="animate-spin text-[var(--nb-accent)]" />;
  if (status === 'succeeded')
    return <Check size={11} className="text-[var(--nb-success)]" />;
  if (status === 'failed') return <X size={11} className="text-[var(--nb-danger)]" />;
  return <Square size={9} className="text-nb-text-3" />;
}
