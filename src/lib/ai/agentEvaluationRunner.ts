/**
 * Running one agent evaluation case through the real command layer.
 *
 * Shared by the live evaluation (`agentEvaluation.live.test.ts`, a real
 * provider, the owner's money) and the offline one
 * (`agentEvaluationOffline.test.ts`, a scripted model, free), so the two
 * cannot drift apart in how a case is set up, answered, applied or scored.
 *
 * Also the estimate: what a run of some cases should cost, worked out from
 * the prompts this build would send, before anything is sent.
 */
import { assets, library, secrets } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import {
  answerAgentQuestionCommand,
  applyAgentChangesetCommand,
  planAgentCommand,
  planAgentSkillCommand,
  runAgentCommand,
} from '@/lib/commands/agentCommands';
import { agentToolParameters } from '@/lib/mcp/toolHandlers';
import type { AgentBudget, AgentRunRecord } from '@/lib/schema';
import { useAgentStore } from '@/lib/state/agentStore';
import { useAiStore } from '@/lib/state/aiStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import {
  agentToolDefinitions,
  DEFAULT_AGENT_BUDGET,
  definitionsFor,
  guideFor,
} from './agent';
import { AGENT_PLAN_GUIDE, toolkitFor } from './agentToolkit';
import {
  scoreAgentCase,
  type AgentCaseResult,
  type AgentEvalCase,
  type AgentEvalState,
} from './agentEvaluation';
import {
  agentEvaluationLibrary,
  AGENT_EVALUATION_CASES,
} from './fixtures/agentEvaluation';
import {
  CARNOT_DIAGRAM_ASSET_ID,
  CARNOT_DIAGRAM_PNG_BASE64,
} from './fixtures/agentEvaluationImage';
import { localDay } from '@/lib/utils/calendar';
import { AGENT_SKILL_IDS, skillInstruction, skillScope } from './agentSkills';
import { providerById, secretKeyFor } from './providers';

export interface AgentEvalOptions {
  /** The JSON decision document even where the provider has native calls. */
  forceJson?: boolean;
  /** Print each run's plan and calls as it finishes. */
  trace?: boolean;
  /** The most this case may spend: the run's own token ceiling, so a run
   * that would cross the evaluation's cap stops itself mid-way. */
  tokenCeiling?: number;
  write?: (text: string) => void;
}

export interface AgentEvalProvider {
  providerId: string;
  model?: string;
  /** What `visualize_note` shows a picture to. */
  visionModel?: string;
  key?: string;
  baseUrl?: string | null;
}

/** Paired cost measurement, isolated from the default paid corpus. The typed
 * half receives exactly the procedure and scope that the fixed plan uses. */
export function skillComparisonCases(today = new Date()): AgentEvalCase[] {
  const fixture = agentEvaluationLibrary();
  const note = fixture.notes.find((n) => n.id === 'eval-lecture-7')!;
  const course = fixture.courses.find((c) => c.id === 'eval-course-physics')!;
  const exam = new Date(today);
  exam.setDate(exam.getDate() + 14);
  const context = { note, course, today: localDay(today), examDate: localDay(exam) };
  return AGENT_SKILL_IDS.flatMap((skill) => {
    const base: AgentEvalCase = {
      id: 'typed-' + skill,
      scope: skillScope(skill, context),
      instruction: skillInstruction(skill, context),
      toolModelTokens: skill === 'prepareExam' ? 32768 : 0,
      // A skill's first reads are made for it, so "some call succeeded" would
      // pass a run that did nothing. The lecture here is filed and announces
      // nothing: leaving it alone is a right answer.
      check: (_state, run) => {
        const made = (tool: string) =>
          run.calls.some((call) => call.tool === tool && call.status === 'succeeded');
        const owed = {
          afterLecture: ['read_note'],
          prepareExam: ['synthesize_notes', 'generate_flashcards', 'create_task'],
          tidyCourse: ['organize', 'link_mentions'],
        }[skill];
        return owed
          .filter((tool) => !made(tool))
          .map((tool) => `${tool} never succeeded`);
      },
    };
    return [
      base,
      {
        ...base,
        id: 'skill-' + skill,
        skillInput:
          skill === 'afterLecture'
            ? { skill, noteId: note.id }
            : { skill, courseId: course.id, examDate: context.examDate },
      },
    ];
  });
}

/** The cases asked for, in the corpus's order. An id that names no case is an
 * error, not an empty run: a typo must not "pass" by testing nothing. */
export function selectAgentCases(
  ids: string[] | undefined,
  from: AgentEvalCase[] = AGENT_EVALUATION_CASES,
): AgentEvalCase[] {
  if (!ids?.length) return from;
  const known = new Set(from.map((entry) => entry.id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) {
    throw new Error(
      `no evaluation case ${unknown.join(', ')}; known cases: ${[...known].join(', ')}`,
    );
  }
  return from.filter((entry) => ids.includes(entry.id));
}

/** Point the agent feature at one provider and model. Returns its label. */
export async function configureAgentProvider(
  provider: AgentEvalProvider,
): Promise<string> {
  const definition = providerById(provider.providerId);
  if (!definition) throw new Error(`unknown provider ${provider.providerId}`);
  const model =
    provider.model ?? definition.featureDefaults?.agent ?? definition.defaultModel;
  const visionModel =
    provider.visionModel ??
    definition.featureDefaults?.imageDrawing ??
    (definition.defaultModel && definition.requiresKey ? definition.defaultModel : model);
  if (definition.requiresKey) {
    if (!provider.key)
      throw new Error('NOTABENE_AGENT_EVAL_KEY is required for this provider');
    await secrets.set(secretKeyFor(definition.id), provider.key);
  }
  await useSettingsStore.getState().update({
    aiFeatureModels: {
      agent: { providerId: definition.id, model },
      synthesis: { providerId: definition.id, model },
      flashcards: { providerId: definition.id, model },
      // Named, so that the picture cannot go to another provider that happens
      // to be usable. The agent's own model need not read pictures.
      imageDrawing: { providerId: definition.id, model: visionModel },
    },
    aiProviders: {
      [definition.id]: {
        enabled: true,
        baseUrl: provider.baseUrl ?? null,
        extraModels: [...new Set([model, visionModel])],
      },
    },
  });
  await useAiStore.getState().refreshProviders();
  return `${definition.label} ${model}`;
}

export async function evaluationState(): Promise<AgentEvalState> {
  const courses = await library.listCourses();
  const sections = (
    await Promise.all(courses.map((course) => library.listSections(course.id)))
  ).flat();
  const summaries = await library.queryNotes({ scope: 'all', limit: 10_000 });
  const notes = (
    await Promise.all(summaries.map((summary) => library.getNote(summary.id)))
  ).filter((note) => note !== null);
  return {
    courses,
    sections,
    notes,
    tags: await library.listTags(),
    tasks: await library.listTasks({ scope: 'all' }),
    taskNoteLinks: await library.listTaskNoteLinks(),
  };
}

/** Reset the library to the evaluation corpus, picture included. */
export async function seedEvaluationLibrary(): Promise<void> {
  memoryLibraryAdapter.reset();
  await library.importLibrary(agentEvaluationLibrary(), 'replace');
  const bytes = Uint8Array.from(atob(CARNOT_DIAGRAM_PNG_BASE64), (char) =>
    char.charCodeAt(0),
  );
  const stored = await assets.put(new Blob([bytes], { type: 'image/png' }), {
    mime: 'image/png',
  });
  if (stored.id !== CARNOT_DIAGRAM_ASSET_ID) {
    throw new Error(
      `the evaluation picture is ${stored.id}, not the id the corpus names`,
    );
  }
}

function budgetFor(options: AgentEvalOptions): AgentBudget | undefined {
  if (options.tokenCeiling === undefined) return undefined;
  return {
    ...DEFAULT_AGENT_BUDGET,
    tokenCeiling: Math.max(1, Math.floor(options.tokenCeiling)),
  };
}

export async function runAgentCase(
  testCase: AgentEvalCase,
  options: AgentEvalOptions = {},
): Promise<AgentCaseResult> {
  const write = options.write ?? ((text: string) => process.stdout.write(text));
  await seedEvaluationLibrary();

  // Answer whatever the agent asks, from the case, as a student at the panel
  // would. A case without answers still gets one, so a question cannot hang.
  const answers = [...(testCase.answers ?? [])];
  const unsubscribe = useAgentStore.subscribe((store) => {
    const waiting = store.runs.find((run) => run.pendingQuestion);
    if (!waiting?.pendingQuestion) return;
    const answer =
      answers.shift() ?? waiting.pendingQuestion.options[0] ?? 'Use your best judgement.';
    queueMicrotask(() => answerAgentQuestionCommand(waiting.id, answer));
  });

  const started = Date.now();
  const budget = budgetFor(options);
  // Baseline evaluations historically count execution only. Include planning
  // in the paired comparison, where skipping that call is part of the saving.
  let planCost = 0;
  try {
    const planned = testCase.skillInput
      ? await planAgentSkillCommand({
          ...testCase.skillInput,
          tokenCeiling: budget?.tokenCeiling,
        })
      : await planAgentCommand(
          {
            instruction: testCase.instruction,
            scope: testCase.scope,
            ...(budget ? { budget } : {}),
          },
          {
            onUsage(tokens) {
              if (testCase.id.startsWith('typed-')) planCost += tokens;
            },
          },
        );
    if (!planned.ok) {
      return scoreAgentCase(
        testCase,
        {
          status: 'failed',
          calls: [],
          questions: 0,
          // A plan that failed was still asked for; nobody reported its cost.
          tokensUsed: testCase.skillInput ? 0 : planCost || planningTokens(),
          wallMs: Date.now() - started,
          error: `plan: ${planned.message}`,
        },
        await evaluationState(),
      );
    }
    // The first run, then each follow-up as the student would send it. The
    // run scored is the last; calls, questions and tokens are the session's.
    const runs: AgentRunRecord[] = [];
    let current: AgentRunRecord = planned.value;
    for (const next of [null, ...(testCase.followUps ?? [])]) {
      if (next !== null) {
        // What the earlier runs of this case left of its ceiling.
        const remaining =
          budget &&
          budget.tokenCeiling -
            runs.reduce((total, entry) => total + entry.tokensUsed, 0);
        if (remaining !== undefined && remaining <= 0) break;
        const followUp = await planAgentCommand({
          instruction: next,
          scope: testCase.scope,
          followUpTo: current.id,
          ...(remaining === undefined
            ? {}
            : { budget: { ...DEFAULT_AGENT_BUDGET, tokenCeiling: remaining } }),
        });
        if (!followUp.ok) break;
        current = followUp.value;
      }
      await runAgentCommand(current.id, {}, { forceJson: options.forceJson });
      // The student's Apply, for a run that set its changes aside for review:
      // the outcome being scored is the library after the run, not the preview.
      const staged = useAgentStore
        .getState()
        .runs.find((entry) => entry.id === current.id);
      if (staged?.changeset?.state === 'pending') {
        await applyAgentChangesetCommand(staged.id);
      }
      current = useAgentStore.getState().runs.find((entry) => entry.id === current.id)!;
      runs.push(current);
      if (options.trace) {
        // A failing case's summary line says what was wrong with the library,
        // not what the agent did to get there. This is the second half.
        write(
          `\n── ${testCase.id}${next !== null ? ` → “${next}”` : ''}: ${current.status}${current.error ? ` (${current.error})` : ''}${current.reviewed === false ? ' [unreviewed]' : ''}\n  plan: ${current.plan.steps.map((step) => step.expectedTools.join('+')).join(' → ')}\n${current.calls
            .map(
              (call) =>
                `  ${call.status.padEnd(9)} ${call.tool} ${JSON.stringify(call.arguments).slice(0, 240)}${
                  call.error ? `\n            ↳ ${call.error.slice(0, 240)}` : ''
                }`,
            )
            .join('\n')}\n`,
        );
      }
    }
    const run = current;
    return scoreAgentCase(
      testCase,
      {
        status: run.status,
        toolMode: run.toolMode,
        calls: runs.flatMap((entry) => entry.calls),
        questions: runs.reduce(
          (total, entry) => total + (entry.questions?.length ?? 0),
          0,
        ),
        tokensUsed: runs.reduce((total, entry) => total + entry.tokensUsed, planCost),
        wallMs: Date.now() - started,
        error: run.error,
      },
      await evaluationState(),
    );
  } finally {
    unsubscribe();
  }
}

// -- Estimate -------------------------------------------------------------------

/** Turns a case is assumed to take, before any follow-up. Calibrated, not
 * counted. With two it landed on the 1.5 figures and then fell a quarter short
 * of the 2026-11-30 run (Mistral native, deepseek-v4-1-flash, six cases, 35k a
 * case). Three errs high, which is the side to err on before spending.
 * Recalibrate when a new paid run gives better numbers. */
const ASSUMED_TURNS = 3;
/** A follow-up is planned and run again. */
const TURNS_PER_FOLLOW_UP = 3;
/** What each turn adds to the transcript the next one resends. */
const TRANSCRIPT_GROWTH_CHARS = 1_600;
/** The system prompt, scope description and instruction, beside the tools. */
const PROMPT_OVERHEAD_CHARS = 9_000;
const OUTPUT_TOKENS_PER_TURN = 450;

/** The plan is one call over the guide and the scope, whatever the mode. */
function planningTokens(charsPerToken = 3.6): number {
  return Math.round(
    (AGENT_PLAN_GUIDE.length + PROMPT_OVERHEAD_CHARS) / charsPerToken + 800,
  );
}

export interface AgentCaseEstimate {
  caseId: string;
  turns: number;
  tokens: number;
}

/**
 * Expected tokens for each case, from the size of what this build sends: the
 * tool definitions (native) or guide (JSON) on every turn, the prompt around
 * them, and a transcript that grows by a call per turn. Deliberately simple; it exists so a paid run is approved
 * against a number, not so the number is exact. It calls nothing.
 */
export function estimateAgentCases(
  cases: AgentEvalCase[],
  mode: { native: boolean; charsPerToken?: number },
): AgentCaseEstimate[] {
  const charsPerToken = mode.charsPerToken ?? 3.6;
  // A plan is not known before it is asked for, so a middling one stands in.
  const toolkit = toolkitFor(
    {
      summary: '',
      noteReferences: [],
      steps: [
        {
          description: '',
          expectedTools: ['update_note', 'organize', 'create_task'],
          noteIds: [],
        },
      ],
    },
    { kind: 'library' },
  );
  const tools = mode.native
    ? JSON.stringify(
        definitionsFor({
          toolDefinitions: agentToolDefinitions(agentToolParameters()),
          toolkit,
        }),
      ).length
    : guideFor(toolkit).length;
  const planning = planningTokens(charsPerToken);
  return cases.map((testCase) => {
    const turns = ASSUMED_TURNS + (testCase.followUps?.length ?? 0) * TURNS_PER_FOLLOW_UP;
    let tokens =
      planning * ((testCase.skillInput ? 0 : 1) + (testCase.followUps?.length ?? 0)) +
      (testCase.toolModelTokens ?? 0);
    for (let turn = 0; turn < turns; turn += 1) {
      const input = tools + PROMPT_OVERHEAD_CHARS + turn * TRANSCRIPT_GROWTH_CHARS;
      tokens += input / charsPerToken + OUTPUT_TOKENS_PER_TURN;
    }
    // Typed, 1.9 Mistral runs reached 61k on exam prep and 98k on course
    // organisation. As 2.1 skills they took 36k and 40k. Three turns
    // underprice all four.
    const floor = /^skill-(prepareExam|tidyCourse)$/.test(testCase.id)
      ? 60_000
      : /^(typed|skill)-prepareExam$/.test(testCase.id)
        ? 120_000
        : /^(typed|skill)-tidyCourse$/.test(testCase.id)
          ? 100_000
          : 0;
    return { caseId: testCase.id, turns, tokens: Math.max(floor, Math.round(tokens)) };
  });
}

export function formatAgentEstimate(
  label: string,
  estimates: AgentCaseEstimate[],
  cap?: number,
): string {
  const total = estimates.reduce((sum, entry) => sum + entry.tokens, 0);
  return [
    ...estimates.map(
      (entry) =>
        `EST   ${entry.caseId.padEnd(22)} ~${String(entry.turns).padStart(2)} turns ${String(entry.tokens).padStart(8)} tok`,
    ),
    `${label}: ~${total} tokens for ${estimates.length} case(s), ~${Math.round(total / Math.max(1, estimates.length))} a case${
      cap
        ? `; the cap of ${cap} would stop it ${total > cap ? 'part-way' : 'nowhere'}`
        : ''
    }. Nothing was sent.`,
  ].join('\n');
}
