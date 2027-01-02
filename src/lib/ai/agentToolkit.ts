/**
 * Which tools a run is shown.
 *
 * Every turn resends the definitions, and all thirty-three took about six
 * thousand tokens of an eight-thousand-token turn. A plan already names the
 * tools it needs, so a run gets those, the reads that go with them, and
 * `more_tools` for the rest. Nothing here grants or refuses anything: scope,
 * staging and the handlers decide that, whatever a model was shown.
 */
import {
  AGENT_TOOL_NAMES,
  AgentToolNameSchema,
  type AgentPlan,
  type AgentScope,
  type AgentToolName,
} from '@/lib/schema';

/** The pseudo-tool that brings in a definition the run was not given. */
export const MORE_TOOLS = 'more_tools';

export interface AgentToolkit {
  /** Shown in full. Grows when the model asks for more. */
  offered: Set<AgentToolName>;
  /** Named only, and brought in through `more_tools`. */
  others: Set<AgentToolName>;
}

/** Finding and reading notes, which any plan may turn out to need. */
const ALWAYS: readonly AgentToolName[] = ['list_notes', 'search_notes', 'read_note'];

/** What a planned tool is rarely used without. */
const WITH: Partial<Record<AgentToolName, readonly AgentToolName[]>> = {
  create_note: ['update_note'],
  create_course: ['organize'],
  update_task: ['list_tasks'],
  complete_task: ['list_tasks'],
  link_task_note: ['list_tasks'],
  read_attachment: ['list_annotations'],
  list_annotations: ['read_attachment'],
  read_version: ['list_versions'],
  list_versions: ['read_version'],
  link_mentions: ['find_mentions'],
};

/**
 * The tools for one plan, or `undefined` when it names none — a follow-up,
 * whose plan is the student's own words — and everything has to be shown.
 */
export function toolkitFor(
  plan: AgentPlan,
  scope: AgentScope,
  /** A web-assisted run may make only the changes its plan named. */
  isAllowed: (tool: AgentToolName) => boolean = () => true,
): AgentToolkit | undefined {
  const planned = plan.steps.flatMap((step) => step.expectedTools);
  if (!planned.length) return undefined;
  const offered = new Set<AgentToolName>();
  for (const tool of [
    ...ALWAYS,
    ...planned.flatMap((name) => [name, ...(WITH[name] ?? [])]),
  ]) {
    if (isAllowed(tool)) offered.add(tool);
  }
  const others = new Set(
    AGENT_TOOL_NAMES.filter(
      (tool) =>
        !offered.has(tool) &&
        isAllowed(tool) &&
        // Refused outside the whole library, and the refusal ends the run.
        (tool !== 'create_course' || scope.kind === 'library'),
    ),
  );
  return { offered, others };
}

/** Bring the named tools in. False when none of them was waiting. */
export function bringIn(toolkit: AgentToolkit, names: unknown): boolean {
  let found = false;
  for (const entry of Array.isArray(names) ? names : [names]) {
    const name = AgentToolNameSchema.safeParse(entry);
    if (name.success && toolkit.others.delete(name.data)) {
      toolkit.offered.add(name.data);
      found = true;
    }
  }
  return found;
}

/** What the planner chooses from: what each tool is for. How to call it is
 * the run's business, and is sent there. */
const PURPOSES: Record<AgentToolName, string> = {
  get_app_state: 'the note, selection, view and task the student has open',
  list_courses: 'courses and their sections',
  list_tags: 'the existing tags',
  list_notes:
    'notes of a course or the library, in the archive or in Trash, without their text',
  search_notes: 'find notes by words, or by meaning',
  read_note: 'the text of one note, and its images',
  create_note: 'write a new note, or copy one, with a prefix or suffix added',
  update_note:
    'change one note’s title or text: add at the top or the end, edit single blocks, add a box, or rewrite it',
  merge_notes: 'merge notes into one; the sources are kept, archived or moved to Trash',
  trash_notes: 'move notes to Trash, where they can be restored',
  restore_notes: 'bring notes back from Trash',
  archive_notes: 'archive many notes at once, or bring them back',
  manage_tags: 'add or remove tags on many notes at once, or rename a tag everywhere',
  create_course: 'create a course; needs the whole library as scope',
  export_notes: 'export notes as Markdown, HTML, PDF or Word into Downloads',
  organize: 'create a section, and move many notes to a course and section',
  list_tasks: 'assignments and to-dos',
  create_task: 'create a task, already linked to its notes; it may repeat',
  update_task: 'change a task, move it to Trash or restore it',
  complete_task: 'tick a task off; the only correct way to finish one',
  link_task_note: 'attach an existing task to a note, or detach it',
  list_annotations: 'a note’s attachments, with PDF highlights and comments',
  read_attachment: 'the text of an attached document',
  list_versions: 'a note’s saved versions',
  read_version: 'the text of one saved version; only the student can restore it',
  define: 'a short definition of a term, without writing anything',
  generate_flashcards:
    'NotaBene’s flashcards: a deck made from up to 10 notes, added to a note. It reads the notes itself',
  synthesize_notes:
    'NotaBene’s synthesis: a new summary, revision sheet, outline, Q&A or glossary from up to 10 notes. It reads the notes itself',
  visualize_note:
    'draw a mind map or diagram of a note, or redraw a photographed chart or diagram in it as an editable drawing (after read_note, which lists the images)',
  find_mentions: 'notes that name another note without linking to it',
  link_mentions: 'turn those mentions into links; the only correct way to link one',
  find_related: 'the notes related to one note, each with its reason',
  review_lecture:
    'what a recorded lecture said and the note misses, what was stressed, and tasks announced; writes nothing',
};

export const AGENT_PLAN_GUIDE = AGENT_TOOL_NAMES.map(
  (name) => `- ${name} — ${PURPOSES[name]}`,
).join('\n');
