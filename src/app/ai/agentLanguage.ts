/**
 * What the agent did, in words a student reads.
 *
 * The run journal is an audit record: it stores the tool name and a JSON
 * preview of what came back, which is the right thing to *keep* and the wrong
 * thing to *show*. `[{"id":"71dnBlhpiffq","courseId":null,…` tells a reader
 * nothing about whether the agent understood them.
 *
 * Everything here is derivation for display only — no new field on
 * `AgentToolCallRecord`, because a persisted schema should not grow to carry a
 * sentence the UI can compute. Two rules make the derivation trustworthy:
 *
 * 1. **Prefer `arguments` over `resultPreview`.** Arguments are stored whole;
 *    the preview is truncated at 500 characters, so `JSON.parse` on a real
 *    `search_notes` result throws more often than not.
 * 2. **Say nothing rather than something wrong.** A call whose outcome cannot
 *    be described returns `null` and the row falls back to the model's own
 *    rationale, which is already on the line above.
 */
import type {
  AgentPlan,
  AgentRunRecord,
  AgentToolCallRecord,
  AgentToolName,
} from '@/lib/schema';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** The tool's own name, as the MCP activity list in Settings already says it. */
export function toolLabel(tool: AgentToolName, t: Translate): string {
  return t(`mcp.tool_${tool}`);
}

/** Plan prose is model-authored. Resolve any known id again at display time so
 * old journals and a missed normalization path still cannot expose one. */
export function planText(plan: AgentPlan, value: string): string {
  return plan.noteReferences.reduce(
    (visible, reference) => visible.split(reference.noteId).join(reference.title),
    value,
  );
}

/** Model-authored prose is never a trustworthy presentation boundary. Older
 * journals predate the prompt rule, so suppress technical contract language
 * instead of letting storage fields leak back into the student-facing pane. */
export function userFacingAgentText(value: string): string | null {
  const technicalTerm = /\b(?:json|mcp|schemas?|tokens?|tool calls?)\b/iu;
  const internalSyntax = /\b[a-z]+(?:[A-Z][A-Za-z0-9]*)+\b|\b[a-z]+_[a-z_]+\b|[{}[\]]/u;
  return technicalTerm.test(value) || internalSyntax.test(value) ? null : value;
}

/**
 * An error string, which — unlike a summary or a rationale — the app wrote, not
 * the model.
 *
 * It must not go through `userFacingAgentText`. That guard trips on a brace,
 * on `snake_case`, and on the word JSON, all of which a real diagnosis
 * contains: "the provider rejected the API key" survived it, but
 * "could not find text in provider response: {…}" did not, and every failure
 * worth acting on was replaced by "the task stopped before it could finish".
 * Only an empty message falls back now.
 */
export function agentErrorText(value: string | undefined): string | null {
  return value?.trim() ? value : null;
}

/** If the model kept a note reference properly structured but wrote a generic
 * sentence, show the trusted library title beside it. */
export function planStepTitles(
  plan: AgentPlan,
  step: AgentPlan['steps'][number],
): string[] {
  const description = planText(plan, step.description).toLocaleLowerCase();
  return step.noteIds.flatMap((noteId) => {
    const title = plan.noteReferences.find((entry) => entry.noteId === noteId)?.title;
    return title && !description.includes(title.toLocaleLowerCase()) ? [title] : [];
  });
}

/**
 * One line describing what a finished call actually did, or `null` when the
 * record does not support an honest answer.
 */
export function callOutcome(
  call: AgentToolCallRecord,
  run: AgentRunRecord,
  t: Translate,
): string | null {
  if (call.status !== 'succeeded') return null;
  const args = call.arguments;
  const parsed = parsePreview(call.resultPreview);
  // A staged write changed nothing yet; saying "Archived 23 notes" here would
  // be the lie the changeset card exists to prevent. Read from the start of
  // the preview, which survives the truncation a whole parse would not.
  const staged = /^\{"staged":true,"notes":(\d+)/.exec(call.resultPreview ?? '');
  if (staged) return t('agent.changeset.staged', { count: Number(staged[1]) });

  switch (call.tool) {
    case 'get_app_state':
      return t('agent.did_get_app_state');

    case 'list_courses':
      return Array.isArray(parsed)
        ? t('agent.did_list_courses', { count: parsed.length })
        : null;

    case 'list_tags':
      return Array.isArray(parsed)
        ? t('agent.did_list_tags', { count: parsed.length })
        : null;

    case 'list_notes':
    case 'search_notes': {
      if (Array.isArray(parsed)) return t('agent.did_notes', { count: parsed.length });
      const query = typeof args.query === 'string' ? args.query : null;
      return query ? t('agent.did_searched', { query }) : null;
    }

    case 'read_note': {
      const title = previewTitle(parsed) ?? touchedTitle(run, args.noteId);
      return title
        ? t('agent.did_read_note', { title })
        : t('agent.did_read_note_generic');
    }

    case 'create_note': {
      const title =
        previewTitle(parsed) ?? (typeof args.title === 'string' ? args.title : null);
      return title ? t('agent.did_create_note', { title }) : null;
    }

    case 'update_note': {
      const title = touchedTitle(run, args.noteId) ?? previewTitle(parsed);
      return title
        ? t('agent.did_update_note', { title })
        : t('agent.did_update_note_generic');
    }

    case 'merge_notes': {
      const title = previewTitle(parsed) ?? touchedTitle(run, parsedId(parsed));
      return title
        ? t('agent.did_merge_notes', { title })
        : t('agent.did_merge_notes_generic');
    }

    case 'trash_notes':
      return t('agent.did_trash_notes', { count: versionedNoteCount(args) });

    case 'restore_notes':
      return t('agent.did_restore_notes', { count: versionedNoteCount(args) });

    case 'archive_notes':
      return t(
        args.archived === false ? 'agent.did_unarchive_notes' : 'agent.did_archive_notes',
        { count: versionedNoteCount(args) },
      );

    case 'manage_tags':
      return t('agent.did_manage_tags');
    case 'create_course':
      return t('agent.did_create_course');
    case 'export_notes':
      return t('agent.did_export_notes');
    case 'organize':
      return t('agent.did_organize');

    case 'list_tasks':
      return Array.isArray(parsed)
        ? t('agent.did_list_tasks', { count: parsed.length })
        : null;

    case 'create_task': {
      const title =
        previewTitle(parsed) ?? (typeof args.title === 'string' ? args.title : null);
      return title ? t('agent.did_create_task', { title }) : null;
    }

    case 'update_task': {
      const title = previewTitle(parsed);
      return title
        ? t('agent.did_update_task', { title })
        : t('agent.did_update_task_generic');
    }

    case 'complete_task': {
      const title = previewTitle(parsed);
      // `done: false` is a reopen, and saying "completed" would be a lie in the
      // one place the student is checking what the agent actually did.
      const reopened = args.done === false;
      if (reopened) {
        return title
          ? t('agent.did_reopen_task', { title })
          : t('agent.did_reopen_task_generic');
      }
      return title
        ? t('agent.did_complete_task', { title })
        : t('agent.did_complete_task_generic');
    }

    case 'link_task_note':
      return args.linked === false
        ? t('agent.did_unlink_task_note')
        : t('agent.did_link_task_note');

    case 'list_annotations':
      // The preview is truncated long before a paper's highlights end, so a
      // count read from it would be a guess.
      return Array.isArray(parsed)
        ? t('agent.did_list_annotations', {
            count: parsed.reduce(
              (sum: number, entry: unknown) =>
                sum +
                (isRecordValue(entry) && Array.isArray(entry.annotations)
                  ? entry.annotations.length
                  : 0),
              0,
            ),
          })
        : null;

    case 'read_attachment': {
      const name =
        isRecordValue(parsed) && typeof parsed.name === 'string' ? parsed.name : null;
      return name
        ? t('agent.did_read_attachment', { name })
        : t('agent.did_read_attachment_generic');
    }

    case 'list_versions':
      return isRecordValue(parsed) && Array.isArray(parsed.versions)
        ? t('agent.did_list_versions', { count: parsed.versions.length })
        : null;

    case 'read_version': {
      const title = previewTitle(parsed) ?? touchedTitle(run, args.noteId);
      return title
        ? t('agent.did_read_version', { title })
        : t('agent.did_read_version_generic');
    }

    case 'define':
      return typeof args.term === 'string'
        ? t('agent.did_define', { term: args.term })
        : null;

    case 'find_mentions':
      return isRecordValue(parsed) && typeof parsed.total === 'number'
        ? t('agent.did_find_mentions', { count: parsed.total })
        : null;

    case 'find_related':
      return isRecordValue(parsed) && typeof parsed.total === 'number'
        ? t('agent.did_find_related', { count: parsed.total })
        : null;

    case 'review_lecture':
      return isRecordValue(parsed) && Array.isArray(parsed.rows)
        ? t('agent.did_review_lecture', { count: parsed.rows.length })
        : null;

    case 'link_mentions':
      return isRecordValue(parsed) && typeof parsed.linked === 'number'
        ? t('agent.did_link_mentions', { count: parsed.linked })
        : t('agent.did_link_mentions_generic');

    case 'generate_flashcards': {
      const title = previewTitle(parsed);
      const cards =
        isRecordValue(parsed) && typeof parsed.cards === 'number' ? parsed.cards : null;
      return title && cards !== null
        ? t('agent.did_generate_flashcards', { count: cards, title })
        : t('agent.did_generate_flashcards_generic');
    }

    case 'synthesize_notes': {
      const title = previewTitle(parsed);
      return title
        ? t('agent.did_synthesize_notes', { title })
        : t('agent.did_synthesize_notes_generic');
    }

    case 'visualize_note': {
      if (typeof args.imageAssetId === 'string') return t('agent.did_recreate_image');
      const title = touchedTitle(run, args.noteId) ?? previewTitle(parsed);
      return title
        ? t('agent.did_visualize_note', { title })
        : t('agent.did_visualize_note_generic');
    }
  }
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsedId(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  return (value as { id?: unknown }).id;
}

function versionedNoteCount(args: Record<string, unknown>): number {
  return Array.isArray(args.notes) ? args.notes.length : 0;
}

/** The plain sentence that replaces a grid of ceilings: where it may work, and
 * when it gives up. Token ceilings are real but they are not a student's unit —
 * they stay in the technical details. */
/**
 * How much of its allowance a run has spent, as one share from 0 to 1: the
 * larger of tokens and actions, since either ceiling ends the run. Time is
 * left out because it is paused while the student answers a question, and a
 * meter that ran on while it was paused would be telling a different story.
 */
export function budgetShare(run: AgentRunRecord): number {
  const tokens =
    run.budget.tokenCeiling > 0 ? run.tokensUsed / run.budget.tokenCeiling : 0;
  const actions =
    run.budget.toolCallCeiling > 0 ? run.calls.length / run.budget.toolCallCeiling : 0;
  return Math.min(1, Math.max(0, tokens, actions));
}

export function limitsSentence(run: AgentRunRecord, t: Translate): string {
  return t('agent.limits', {
    scope: scopePhrase(run.scope, t),
    steps: run.budget.toolCallCeiling,
    minutes: Math.max(1, Math.round(run.budget.wallClockMs / 60_000)),
  });
}

/**
 * The scope as it appears *inside* a sentence, which is not the same string as
 * the scope on a menu row. "Bibliothèque" is a fine label and a bad object —
 * French wants "toute la bibliothèque" after a preposition, and English wants
 * the article too.
 */
function scopePhrase(scope: AgentRunRecord['scope'], t: Translate): string {
  if (scope.kind === 'selection')
    return t('agent.limitsScopeSelection', { count: scope.noteIds.length });
  if (scope.kind === 'course') return t('agent.limitsScopeCourse');
  return t('agent.limitsScopeLibrary');
}

function parsePreview(preview: string | undefined): unknown {
  if (!preview) return null;
  try {
    return JSON.parse(preview);
  } catch {
    // Truncated at 500 characters, which is most real results. The caller has
    // a fallback for exactly this.
    return null;
  }
}

function previewTitle(parsed: unknown): string | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const title = (parsed as { title?: unknown }).title;
  return typeof title === 'string' && title.trim() ? title : null;
}

/** The run already records the title of every note it wrote to, whole and
 * untruncated — a better source than any preview. */
function touchedTitle(run: AgentRunRecord, noteId: unknown): string | null {
  if (typeof noteId !== 'string') return null;
  const touched = run.touchedNotes.find((entry) => entry.noteId === noteId);
  return touched?.title.trim() ? touched.title : null;
}
