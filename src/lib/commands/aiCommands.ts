/**
 * AI mutations.
 *
 * Every one of these ends in a call to `createNoteCommand` or
 * `updateNoteCommand` with `source: 'ai'`, which is what makes the plan's three
 * guards real rather than aspirational:
 *
 *   1. the model's output was parsed through a Zod schema in `src/lib/ai/`;
 *   2. the user accepted specific blocks in the diff panel;
 *   3. `updateNoteCommand` snapshots the pre-edit note with `cause: 'ai'`
 *      before writing, so the version being replaced is in history.
 *
 * Producing the proposal is *not* a command — nothing is mutated by asking a
 * model a question, and putting the network call behind the same door as a
 * write would only blur where the guards are.
 */
import { z } from 'zod';
import { searchWeb } from '@/lib/ai/webSearch';
import i18n from '@/lib/i18n';
import { markdownToDoc } from '@/editor/markdown';
import { library } from '@/lib/adapters';
import {
  AiError,
  applyProposal,
  checkSourceLimits,
  estimateTokens,
  loadProvider,
  reportStage,
  requestAnswer,
  requestRewrite,
  requestSynthesis,
  resolveFeature,
  type AiFeature,
  type AiRunOptions,
  type AiUnavailableReason,
  type AskMode,
  type AskScope,
  type AskTurn,
  type Passage,
  type ResolvedProvider,
  type RewriteMode,
  type RewriteResult,
  type SynthesisStyle,
} from '@/lib/ai';
import { RewriteProposalSchema, type Note } from '@/lib/schema';
import { syncLibrary } from '@/lib/state/libraryChanges';
import { useEditorStore } from '@/lib/state/editorStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { useAiStore } from '@/lib/state/aiStore';
import { createNoteCommand, updateNoteCommand } from './noteCommands';
import { ensureTagCommand } from './organizationCommands';
import { gatherAskSourcesCommand } from './retrievalCommands';
import { fail, ok, type CommandContext, type CommandResult } from './types';

/** Every AI command runs as the AI, never as the user: the snapshot cause and
 * the version history entry both depend on it. */
const AI = { source: 'ai' } as const;

export type ProviderLookup =
  | { ok: true; provider: ResolvedProvider }
  | { ok: false; reason: AiUnavailableReason | string };

/** `not_supported` carries the reason verbatim so the UI can turn it into the
 * right sentence — "connect a provider" and "that provider has no address" send
 * the user to different places.
 *
 * Exported because the study features in `studyCommands.ts` resolve providers
 * the same way; "which provider answers what" gets one implementation. */
export async function providerFor(feature: AiFeature): Promise<ProviderLookup> {
  const settings = useSettingsStore.getState().settings;
  const keyed = useAiStore.getState().configuredProviderIds;
  // Detection is refreshed by the UI, not here: a run must not wait on a probe
  // to a runtime that may not be listening. Whatever the last look found is
  // what the pill promised, and the two have to agree.
  const detected = useAiStore.getState().localModels;
  const availability = resolveFeature(feature, settings, keyed, detected);
  if (!availability.available) return { ok: false, reason: availability.reason };
  try {
    return { ok: true, provider: await loadProvider(availability) };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function language(): string {
  return useSettingsStore.getState().settings.locale;
}

/**
 * Refuse a selection that is too big for a multi-note AI feature, or `null`.
 *
 * Shared by synthesis, flashcards and podcast: all three read the same
 * `multiSelection`, and before bulk selection existed none of them could be
 * handed more than one note. The reason travels in `details` rather than in
 * the message, because the dialog has to say it in the student's language and
 * a string assembled here would arrive in whatever this file was written in.
 */
export function sourceLimitFailure<T>(notes: Note[]): CommandResult<T> | null {
  const over = checkSourceLimits(notes, estimateTokens);
  if (!over) return null;
  return fail(
    'invalid_input',
    over.limit === 'too_many_notes'
      ? `${over.notes} notes selected, over the limit`
      : `about ${over.tokens} tokens selected, over the budget`,
    over,
  );
}

/**
 * Read a failed provider call.
 *
 * A cancel gets its own code because it is not a failure: the student pressed
 * the button, they know what happened, and a red line under the dialog saying
 * "cancelled" reads as though something broke. The signal is authoritative
 * rather than the message — an abort surfaces as several different sentences
 * depending on which layer noticed first.
 *
 * Exported for `studyCommands.ts`, whose three features cancel the same way.
 */
export function aiFailure<T>(error: unknown, signal?: AbortSignal): CommandResult<T> {
  const message = error instanceof Error ? error.message : String(error);
  if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
    return fail('cancelled', 'cancelled');
  }
  // The transport asks before contacting an address it does not know
  // (`ai.rs`), and the student said no. Their answer, not a fault.
  const declined = /origin_declined:.*?contact (\S+)/.exec(message);
  if (declined) {
    return fail(
      'not_supported',
      i18n.t('ai.error_origin_declined', { origin: declined[1] }),
      {
        aiReason: 'origin_declined',
      },
    );
  }
  return fail(
    'invalid_input',
    message,
    error instanceof AiError && error.code ? { aiReason: error.code } : undefined,
  );
}

// -- Rewrite -----------------------------------------------------------------

export interface ProposeRewriteInput {
  noteId: string;
  mode: RewriteMode;
  instruction?: string;
}

/**
 * Ask for a rewrite. Returns a proposal; writes nothing.
 *
 * Flushes the editor first. Autosave debounces by 800 ms, so a user who
 * finishes a sentence and immediately presses Rewrite would otherwise have the
 * model correct the version from before that sentence — and then the diff would
 * offer to delete it.
 */
export async function proposeRewriteCommand(
  input: ProposeRewriteInput,
  options: AiRunOptions = {},
): Promise<CommandResult<RewriteResult>> {
  await useEditorStore.getState().flush();
  const note = await library.getNote(input.noteId);
  if (!note) return fail('not_found', `no note ${input.noteId}`);

  const lookup = await providerFor('rewrite');
  if (!lookup.ok) return fail('not_supported', lookup.reason);

  try {
    const result = await requestRewrite(
      {
        provider: lookup.provider,
        doc: note.doc,
        mode: input.mode,
        instruction: input.instruction,
        language: language(),
      },
      options,
    );
    return ok(result);
  } catch (error) {
    return aiFailure(error, options.signal);
  }
}

const ApplyRewriteInput = z.object({
  noteId: z.string().min(1),
  proposal: RewriteProposalSchema,
  /** Positions in `proposal.blocks`, not block indexes — two edits can target
   * the same block, and the user accepts them one at a time. */
  accepted: z.array(z.number().int().nonnegative()),
});
export type ApplyRewriteInput = z.infer<typeof ApplyRewriteInput>;

export async function applyRewriteCommand(
  input: ApplyRewriteInput,
): Promise<CommandResult<Note>> {
  const parsed = ApplyRewriteInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid rewrite input', parsed.error.issues);
  }
  if (!parsed.data.accepted.length) {
    return fail('invalid_input', 'nothing accepted');
  }

  await useEditorStore.getState().flush();
  const note = await library.getNote(parsed.data.noteId);
  if (!note) return fail('not_found', `no note ${parsed.data.noteId}`);

  const doc = applyProposal(
    note.doc,
    parsed.data.proposal,
    new Set(parsed.data.accepted),
  );
  const result = await updateNoteCommand(
    { noteId: note.id, baseUpdatedAt: note.updatedAt, doc },
    AI,
  );
  if (result.ok) await useEditorStore.getState().openNote(note.id);
  return result;
}

// -- Synthesis ---------------------------------------------------------------

export interface SynthesizeInput {
  noteIds: string[];
  style: SynthesisStyle;
  /** Free-text brief, for the `custom` style. Empty for the preset shapes. */
  instructions?: string;
  /** Instead of the title the model proposes. */
  title?: string;
}

type SummaryDraft = Pick<Note, 'title' | 'doc' | 'courseId' | 'sectionId'>;
export async function proposeSynthesisCommand(
  input: SynthesizeInput,
  options: AiRunOptions = {},
): Promise<CommandResult<SummaryDraft>> {
  await useEditorStore.getState().flush();

  const notes: Note[] = [];
  for (const noteId of input.noteIds) {
    const note = await library.getNote(noteId);
    if (note) notes.push(note);
  }
  if (!notes.length) return fail('not_found', 'none of those notes exist');
  const overLimit = sourceLimitFailure<SummaryDraft>(notes);
  if (overLimit) return overLimit;

  const lookup = await providerFor('synthesis');
  if (!lookup.ok) return fail('not_supported', lookup.reason);

  let result;
  try {
    result = await requestSynthesis(
      {
        provider: lookup.provider,
        sources: notes,
        style: input.style,
        instructions: input.instructions,
        language: language(),
      },
      options,
    );
  } catch (error) {
    return aiFailure(error, options.signal);
  }

  const courseIds = new Set(notes.map((note) => note.courseId ?? null));
  const courseId = courseIds.size === 1 ? (notes[0]?.courseId ?? null) : null;
  const sectionIds = new Set(notes.map((note) => note.sectionId ?? null));
  const sectionId =
    courseId && sectionIds.size === 1 ? (notes[0]?.sectionId ?? null) : null;

  return ok({ title: input.title ?? result.title, doc: result.doc, courseId, sectionId });
}

/**
 * Summarise one or more notes into a new one.
 *
 * The new note lands beside its sources — in the same course when they agree on
 * one, in the inbox when they do not — tagged `type:summary` and linking back.
 * Filing it somewhere the student was not looking is how a generated note gets
 * lost the moment it is made.
 */
export async function synthesizeNotesCommand(
  input: SynthesizeInput,
  options: AiRunOptions = {},
  /** The dialog writes as the AI; an agent tool passes its run's context. */
  context: CommandContext = AI,
): Promise<CommandResult<Note>> {
  const draft = await proposeSynthesisCommand(input, options);
  if (!draft.ok) return draft;
  const tag = await ensureTagCommand({ name: 'summary', namespace: 'type' }, context);

  const created = await createNoteCommand(
    {
      ...draft.value,
      tagIds: tag.ok ? [tag.value.id] : [],
    },
    context,
  );
  if (!created.ok) return created;

  await syncLibrary('tags');
  return created;
}

// -- Ask ---------------------------------------------------------------------

export interface AskInput {
  webSearch?: boolean;
  /** Explicit sources. The first is the anchor when `scope` widens the search. */
  noteIds: string[];
  /**
   * How far to look. Omitted or `'note'` means "use `noteIds` as given" — no
   * search runs, which is what keeps single-note Ask exactly as it was.
   */
  scope?: AskScope;
  mode: AskMode;
  question: string;
  history: AskTurn[];
  /** Let the answer refer to passages. For a surface that can open them. */
  citations?: boolean;
}

/** What the panel needs to render a citation: never parsed out of the answer,
 * always taken from what we actually sent. */
export interface AskSourceRef {
  moment?: import('@/lib/ai/retrieval').LectureMoment;
  noteId: string;
  title: string;
  truncated: boolean;
  /** Development-only readout; see `RetrievedSource.score`. */
  score: number;
}

export interface AskAnswer {
  webSources?: AskTurn['webSources'];
  /** Without references. */
  answer: string;
  /** With `[^1]`, `[^2]`… which `citations` holds in that order. Every one
   * names a passage that was sent. */
  cited: string;
  citations: Passage[];
  sources: AskSourceRef[];
  /** Relevant notes that did not fit the budget. */
  droppedCount: number;
}

/** A name for each conversation whose notes stay the same from one question to
 * the next, which is when a cached prompt is read again. A wider search picks
 * other notes each time. Random, so that it says nothing about the note. */
const cacheKeys = new Map<string, string>();
function askCacheKey(input: AskInput, scope: AskScope): string | undefined {
  if (scope !== 'note' && scope !== 'linked') return undefined;
  const thread = [...input.noteIds, input.mode, scope].join('|');
  const key = cacheKeys.get(thread) ?? crypto.randomUUID();
  cacheKeys.set(thread, key);
  return key;
}

/**
 * Answer a question about the open note, its course, or the whole library.
 * Reads only — it is here beside the others so that "which provider answers
 * what" has one implementation, not because it mutates anything.
 */
export async function askAboutNotesCommand(
  input: AskInput,
  options: AiRunOptions = {},
): Promise<CommandResult<AskAnswer>> {
  await useEditorStore.getState().flush();

  const lookup = await providerFor('ask');
  if (!lookup.ok) return fail('not_supported', lookup.reason);

  const scope = input.scope ?? 'note';
  let sources: (AskSourceRef & Pick<Note, 'doc'> & { startBlock?: number })[];
  let droppedCount = 0;

  if (scope === 'note') {
    const notes: Note[] = [];
    for (const noteId of input.noteIds) {
      const note = await library.getNote(noteId);
      if (note) notes.push(note);
    }
    if (!notes.length) return fail('not_found', 'open a note to ask about it');
    sources = notes.map((note) => ({
      noteId: note.id,
      title: note.title,
      doc: note.doc,
      truncated: false,
      score: 1,
    }));
  } else {
    const anchorId = input.noteIds[0];
    if (!anchorId) return fail('not_found', 'open a note to ask about it');
    reportStage(options.signal, scope === 'linked' ? 'reading' : 'searching');
    const gathered = await gatherAskSourcesCommand({
      anchorNoteId: anchorId,
      scope,
      question: input.question,
      priorQuestions: input.history
        .filter((turn) => turn.role === 'user')
        .map((turn) => turn.content),
      provider: lookup.provider.definition,
    });
    if (options.signal?.aborted) return fail('cancelled', 'cancelled');
    if (!gathered.ok) return gathered;
    sources = gathered.value.sources.map((source) => ({
      noteId: source.noteId,
      title: source.title,
      doc: source.doc,
      truncated: source.truncated,
      score: source.score,
      startBlock: source.trace.section?.startBlock,
      ...(source.moment && { moment: source.moment }),
    }));
    droppedCount = gathered.value.droppedCount;
  }

  try {
    const web =
      input.webSearch &&
      input.mode === 'knowledge' &&
      useSettingsStore.getState().settings.mistralWebSearch
        ? await searchWeb(lookup.provider, input.question, {
            ...options,
            stage: 'web',
          })
        : undefined;
    if (web === null) return fail('invalid_input', i18n.t('ai.webNoSources'));
    const reply = await requestAnswer(
      {
        web,
        provider: lookup.provider,
        mode: input.mode,
        scope,
        sources,
        history: input.history,
        question: input.question,
        citations: input.citations,
        cacheKey: askCacheKey(input, scope),
        language: language(),
      },
      options,
    );
    return ok({
      ...reply,
      ...(web && { webSources: web.sources }),
      sources: sources.map(({ noteId, title, truncated, score, moment }) => ({
        ...(moment && { moment }),
        noteId,
        title,
        truncated,
        score,
      })),
      droppedCount,
    });
  } catch (error) {
    return aiFailure(error, options.signal);
  }
}

/** Turn an answer into a note of its own — the natural next step after a
 * question worth keeping, and the only way an Ask result ever gets persisted. */
export async function saveAnswerAsNoteCommand(
  source: Note,
  question: string,
  answer: string,
): Promise<CommandResult<Note>> {
  const doc = markdownToDoc(answer);
  return createNoteCommand(
    {
      title: question.slice(0, 120),
      courseId: source.courseId,
      sectionId: source.sectionId,
      doc: {
        type: 'doc',
        content: [
          ...doc.content,
          { type: 'horizontalRule' },
          {
            type: 'paragraph',
            content: [
              {
                type: 'wikiLink',
                attrs: { title: source.title || 'Untitled', noteId: source.id },
              },
            ],
          },
        ],
      },
    },
    AI,
  );
}

/** Selection reviews keep the editor transaction (and its undo history) while
 * preserving the durable pre-AI version before any accepted text is inserted. */
export async function applyEditorAiSelectionCommand(
  noteId: string,
  apply: () => boolean,
): Promise<CommandResult<void>> {
  const store = useEditorStore;
  await store.getState().flush();
  if (
    store.getState().note?.id !== noteId ||
    store.getState().saveState === 'error' ||
    store.getState().conflict
  ) {
    return fail('conflict', i18n.t('contextMenu.changed'));
  }
  try {
    await library.createSnapshot(noteId, AI.source);
    if (store.getState().note?.id !== noteId || !apply()) {
      return fail('conflict', i18n.t('contextMenu.changed'));
    }
    await store.getState().flush();
    if (store.getState().saveState === 'error')
      return fail('storage_failed', i18n.t('contextMenu.saveFailed'));
    return ok(undefined);
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
}
