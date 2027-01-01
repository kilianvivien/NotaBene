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
import { CornerDownRight, Plus } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassButton, GlassPopupButton } from '@/components/glass';
import type { AskScope } from '@/lib/ai';
import type { AgentSkillId } from '@/lib/ai/agentSkills';
import {
  applyAgentChangesetCommand,
  discardAgentChangesetCommand,
  planAgentCommand,
  planAgentSkillCommand,
  runAgentCommand,
  undoAgentRunCommand,
} from '@/lib/commands';
import type { AgentRunRecord, AgentScope } from '@/lib/schema';
import { platformRuntime } from '@/lib/platform/runtime';
import { useAgentStore } from '@/lib/state/agentStore';
import { beginRun, cancelRun, endRun, useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';

import { useUiStore } from '@/lib/state/uiStore';
import { cn } from '@/lib/utils/cn';
import { aiErrorMessage } from './aiErrorMessage';
import { useWebSearch } from './useWebSearch';
import { AiComposer, AiModeTabs, Eyebrow, PanelIntro, WaitingLine } from './AiPanelParts';
import { SkillCards, SkillSetup, type SkillStart } from './AgentSkills';
import { agentErrorText } from './agentLanguage';
import { SCOPE_ICONS } from './scopeIcons';
import { useAiAvailability } from './useAiAvailability';
import { RunView, RunActions } from './AgentRunView';

/** The student's own agent, still without a design. Left out of every build
 * that is shipped (plan §2.1, phase 4). */
const OwnAgentChat = import.meta.env.DEV ? lazy(() => import('./OwnAgentChat')) : null;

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
  const web = useWebSearch(availability, busy);

  const [instruction, setInstruction] = useState('');
  const [undoing, setUndoing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [requiredScope, setRequiredScope] = useState<'library' | null>(null);
  /** A skill picked and not yet started: its setup card replaces the list. */
  const [skill, setSkill] = useState<AgentSkillId | null>(null);
  const [ownAgent, setOwnAgent] = useState(false);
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
        ...(web.consume() && { webSearch: true }),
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
    const recorded = useAgentStore
      .getState()
      .runs.find((entry) => entry.id === runId)?.error;
    if (recorded) return;
    setError(agentErrorText(response.message) ?? t('agent.errorFallback'));
  }

  async function undo() {
    if (!run) return;
    setUndoing(true);
    setError('');
    const response = await undoAgentRunCommand(run.id);
    setUndoing(false);
    if (response.ok) return;
    const refused = (
      response.details as
        { undo?: { why: 'changed' | 'noVersion'; notes: string[] } } | undefined
    )?.undo;
    setError(
      refused
        ? t(`agent.undoRefused.${refused.why}`, {
            notes: refused.notes
              .map((title) => title || t('noteList.untitled'))
              .join(', '),
          })
        : (agentErrorText(response.message) ?? t('agent.errorFallback')),
    );
  }

  async function applyChanges() {
    if (!run) return;
    setApplying(true);
    setError('');
    const response = await applyAgentChangesetCommand(run.id);
    setApplying(false);
    if (!response.ok)
      setError(agentErrorText(response.message) ?? t('agent.errorFallback'));
  }

  function discardChanges() {
    if (!run) return;
    const response = discardAgentChangesetCommand(run.id);
    if (!response.ok)
      setError(agentErrorText(response.message) ?? t('agent.errorFallback'));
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

  if (OwnAgentChat && ownAgent) {
    return (
      <Suspense fallback={null}>
        <OwnAgentChat
          scope={agentScope(effective, noteId, selected, courseId)}
          onBack={() => setOwnAgent(false)}
        />
      </Suspense>
    );
  }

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
              className="ml-auto grid size-7 shrink-0 place-items-center rounded-full text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text-2"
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
            onOwnAgent={
              OwnAgentChat && platformRuntime.capabilities.mcpServer
                ? () => setOwnAgent(true)
                : undefined
            }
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
                className="mt-1.5 rounded-full bg-[var(--nb-paper)] px-2 py-1 font-medium text-[var(--nb-accent)] transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)]"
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
                options={web.control}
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
          options={web.control}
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
  onOwnAgent,
  disabled,
  taskContext,
  noteId,
  onPickSkill,
  onPick,
}: {
  onOwnAgent?(): void;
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
      <PanelIntro title={t('agent.emptyTitle')} />
      {onOwnAgent && (
        <GlassButton size="sm" onClick={onOwnAgent}>
          {t('ownAgent.title')}
        </GlassButton>
      )}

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
