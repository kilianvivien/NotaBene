/**
 * A change the student's own agent asks for, in words: what the card says.
 * There is no plan review with this agent, so the card is the review (plan
 * §2.1). Everything the call carries is either said here or reported as
 * `complete: false`, and the card then shows the call itself.
 */
import type { TFunction } from 'i18next';
import { keySuffix } from '@/app/tasks/taskLabels';
import { tagLabel } from '@/lib/notes/tagLabel';
import {
  TAG_NAMESPACES,
  type Course,
  type Section,
  type Tag,
  type TagNamespace,
} from '@/lib/schema';
import type { AcpCard } from '@/lib/schema/acp';

interface Names {
  courses: Course[];
  sections: Record<string, Section[]>;
  tags: Tag[];
}

interface ChangeInWords {
  title: string;
  lines: string[];
  /** Nothing in the call went unsaid. */
  complete: boolean;
}

type Args = Record<string, unknown>;

/** Said by the title and the list of notes. */
const SHOWN = ['noteId', 'taskId', 'notes', 'baseUpdatedAt'];
/** Said by the text before and after, when the card has one. Not `doc`, which
 * can change what that text does not show: a drawing, or where a link of a
 * note leads. */
const TEXT = ['markdown', 'prependMarkdown', 'appendMarkdown', 'patches'];

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const record = (value: unknown): Args =>
  value && typeof value === 'object' ? (value as Args) : {};
const text = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

export function changeInWords(
  card: AcpCard,
  names: Names,
  t: TFunction,
  locale: string,
): ChangeInWords {
  const { change, tool } = card;
  const args = record(change.arguments);
  const said = change.hunks.length ? [...SHOWN, ...TEXT] : SHOWN;
  const left = new Set(Object.keys(args).filter((key) => !said.includes(key)));
  const lines: string[] = [];
  let complete = true;

  const untitled = t('noteList.untitled');
  const count = change.notes.length;
  const name = change.notes[0]?.title || untitled;
  const say = (key: string, values: Args = {}) =>
    lines.push(t(`ownAgent.change.${key}`, values));
  /** Take an argument, so that it counts as said. */
  const take = (key: string): unknown => {
    left.delete(key);
    return args[key];
  };
  const title = (key: string, values: Args = {}): string =>
    t(`ownAgent.change.${key}`, { name, count, ...values });

  const created = record(args.createSection);
  function place(courseId: unknown, sectionId: unknown): string {
    if (!courseId) return t('sidebar.inbox');
    const course =
      names.courses.find((entry) => entry.id === courseId)?.name ??
      change.courses.find((entry) => entry.id === courseId)?.title;
    if (!course) complete = false;
    const where = course ?? t('agent.changeset.unknownDestination');
    if (!sectionId) return where;
    const section = (names.sections[String(courseId)] ?? []).find(
      (entry) => entry.id === sectionId,
    )?.name;
    // A section made by this same call has no id yet.
    const made = created.courseId === courseId ? text(created.name) : null;
    if (!section && !made) complete = false;
    return `${where} / ${section ?? made ?? t('agent.changeset.unknownDestination')}`;
  }

  function tagName(raw: unknown): string {
    const [first, ...rest] = String(raw).split(':');
    const known = TAG_NAMESPACES.includes(first as TagNamespace) && rest.length > 0;
    return tagLabel(
      known
        ? { namespace: first as TagNamespace, name: rest.join(':') }
        : { namespace: null, name: String(raw) },
      t,
    ).full;
  }
  const knownTag = (id: unknown): string => {
    const tag = names.tags.find((entry) => entry.id === id);
    if (!tag) complete = false;
    return tag ? tagLabel(tag, t).full : t('agent.changeset.unknownDestination');
  };
  const filing = () => {
    if (!('courseId' in args) && !('sectionId' in args)) return;
    // Another section of the course the note is in: the call names no course.
    const courseId = 'courseId' in args ? take('courseId') : undefined;
    const sectionId = take('sectionId');
    if (courseId === undefined) complete = false;
    else say('into', { place: place(courseId, sectionId) });
  };
  const date = (key: string) => {
    if (!(key in args)) return;
    const value = text(take(key));
    // An instant that cannot be read is shown as it was written.
    const at = value && !/T/.test(value) ? `${value}T00:00` : value;
    const shown = at && !Number.isNaN(Date.parse(at)) ? fullDate(at, locale) : value;
    say(key, { date: shown ?? t('tasks.noDate') });
  };
  function task() {
    if (args.details) say('details', { text: take('details') });
    for (const key of ['prependDetails', 'appendDetails']) {
      if (args[key]) say('addDetails', { text: take(key) });
    }
    if ('courseId' in args) say('into', { place: place(take('courseId'), null) });
    date('dueAt');
    date('remindAt');
    const status = text(take('status'));
    if (status) say('status', { value: t(`tasks.status${statusKey(status)}`) });
    const priority = text(take('priority'));
    if (priority) say('priority', { value: t(`tasks.priority${keySuffix(priority)}`) });
    if ('recurrence' in args) {
      const rule = record(args.recurrence);
      const freq = text(rule.freq);
      // Anything but a plain rule is left to the call itself.
      const plain = (rule.interval ?? 1) === 1 && !list(rule.weekdays).length;
      if (!freq || plain) left.delete('recurrence');
      say('repeats', { value: t(`tasks.recurrence${freq ? keySuffix(freq) : 'None'}`) });
    }
    if (args.trashed !== undefined) say(take('trashed') ? 'trashed' : 'untrashed');
    if (count) {
      take('noteIds');
      say('linkedTo', {
        names: change.notes.map((note) => note.title || untitled).join(', '),
      });
    }
  }

  let heading: string;
  switch (tool) {
    case 'update_note': {
      heading = title('updateNote');
      const next = text(take('title'));
      if (next !== null) say('newTitle', { title: next || untitled });
      filing();
      if ('archived' in args) say(take('archived') ? 'archived' : 'unarchived');
      break;
    }
    case 'create_note': {
      heading = title('createNote', { name: text(take('title')) || untitled });
      filing();
      const tags = list(take('tags'));
      if (tags.length) say('tags', { names: tags.map(tagName).join(', ') });
      if (take('copyFrom')) say('copyOf', { name });
      break;
    }
    case 'merge_notes': {
      heading = title('mergeNotes');
      const next = text(take('title'));
      if (next) say('newTitle', { title: next });
      const fate = text(take('sourceFate')) ?? 'keep';
      say(`sources_${fate}`);
      break;
    }
    case 'trash_notes':
      heading = title('trashNotes');
      break;
    case 'restore_notes':
      heading = title('restoreNotes');
      break;
    case 'archive_notes':
      heading = title(take('archived') === false ? 'unarchiveNotes' : 'archiveNotes');
      break;
    case 'link_mentions':
      heading = title('linkMentions', { count: list(take('links')).length });
      for (const link of list(args.links).map(record)) {
        const [from, to] = [link.sourceId, link.targetId].map((id) =>
          change.notes.find((note) => note.id === id),
        );
        if (!from || !to) complete = false;
        else lines.push(`${from.title || untitled} → ${to.title || untitled}`);
      }
      break;
    case 'manage_tags': {
      heading = title(count ? 'tagNotes' : 'renameTags');
      const added = list(take('add'));
      if (added.length) say('tagsAdded', { names: added.map(tagName).join(', ') });
      const removed = list(take('remove'));
      if (removed.length) say('tagsRemoved', { names: removed.map(knownTag).join(', ') });
      for (const entry of list(take('rename')).map(record)) {
        const space = text(entry.namespace);
        say('tagRenamed', {
          from: knownTag(entry.tagId),
          to: tagName(space ? `${space}:${String(entry.name)}` : entry.name),
        });
      }
      break;
    }
    case 'create_course':
      heading = title('createCourse', { name: text(take('name')) });
      for (const key of ['professor', 'semester']) {
        if (args[key]) lines.push(String(take(key)));
      }
      break;
    case 'organize': {
      heading = title(count ? 'fileNotes' : 'createSection');
      take('createSection');
      if (created.name) {
        say('newSection', { name: created.name, course: place(created.courseId, null) });
      }
      const places = new Map<string, number>();
      for (const move of list(take('moves')).map(record)) {
        const where = place(move.courseId, move.sectionId);
        places.set(where, (places.get(where) ?? 0) + 1);
      }
      for (const [destination, moved] of places) {
        lines.push(t('agent.changeset.move', { count: moved, destination }));
      }
      break;
    }
    case 'create_task':
      heading = title('createTask', { name: text(take('title')) });
      task();
      break;
    case 'update_task': {
      heading = title('updateTask', { name: change.task?.title });
      const next = text(take('title'));
      if (next) say('newTitle', { title: next });
      task();
      break;
    }
    case 'complete_task':
      heading = title(take('done') === false ? 'reopenTask' : 'completeTask', {
        name: change.task?.title,
      });
      break;
    case 'link_task_note':
      heading = title(take('linked') === false ? 'unlinkTask' : 'linkTask', {
        task: change.task?.title,
      });
      break;
    case 'export_notes':
      heading = title('exportNotes', { format: text(take('format'))?.toUpperCase() });
      for (const key of ['noteIds', 'includeToc', 'layout']) take(key);
      if (args.fileName) lines.push(String(take('fileName')));
      break;
    default:
      heading = t(`mcp.tool_${tool}`, { defaultValue: tool });
      complete = false;
  }
  return { title: heading, lines, complete: complete && left.size === 0 };
}

/** With its year, which a model gets wrong and a card must not hide. */
function fullDate(iso: string, locale: string): string {
  const date = new Date(iso);
  const allDay = date.getHours() === 0 && date.getMinutes() === 0;
  return date.toLocaleDateString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(!allDay && { hour: 'numeric', minute: '2-digit' }),
  });
}

function statusKey(status: string): string {
  return status.split(/[-_]/).map(keySuffix).join('');
}
