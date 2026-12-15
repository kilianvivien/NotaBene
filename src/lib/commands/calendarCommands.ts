/**
 * Tasks to and from a calendar (plan §19).
 *
 * Export is a file, not a feed: a live subscription would need an HTTP
 * endpoint, and NotaBene's only listener is the authenticated MCP server,
 * which a calendar cannot authenticate to. Re-exporting replaces the events
 * instead, through stable `UID`s. Import is an importer in all but name —
 * read, plan, show, then write — and shares the notes' `import_key`
 * discipline, so next week's copy of a Moodle calendar updates the tasks it
 * made rather than doubling them.
 *
 * No MCP tool reaches either. Writing a file at an agent's request is what
 * made `export_write` a vulnerability once, and an agent can already create
 * tasks one at a time under its own ceilings.
 */
import { dialog, exporter, library } from '@/lib/adapters';
import { tasksToIcs, timetableToIcs } from '@/lib/export/ics';
import {
  IcsRefusal,
  parseIcs,
  planCalendarImport,
  type CalendarPlan,
  type PlannedCalendarTask,
} from '@/lib/import/ics';
import { newId, type Task } from '@/lib/schema';
import {
  timetableCommand,
  planTimetableImport,
  type GroupChoice,
  type TimetablePlan,
} from '@/lib/import/timetable';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { fail, ok, type CommandResult } from './types';

declare const __APP_VERSION__: string | undefined;

export interface CalendarExportScope {
  /** One course's tasks; `undefined` for every course (and the unfiled). */
  courseId?: string;
  /** Completed tasks too. Off by default: a calendar is for what is ahead. */
  includeDone?: boolean;
}

/** The tasks an export would contain, and how many have no date to put on a
 * calendar. A read, so the dialog can say both before anything is written. */
export function calendarExportTasks(
  tasks: readonly Task[],
  scope: CalendarExportScope,
): {
  tasks: Task[];
  withoutDueDate: number;
} {
  const chosen = tasks.filter(
    (task) =>
      !task.trashedAt &&
      (scope.courseId === undefined || task.courseId === scope.courseId) &&
      (scope.includeDone || task.status !== 'done'),
  );
  return {
    tasks: chosen.filter((task) => task.dueAt),
    withoutDueDate: chosen.filter((task) => !task.dueAt).length,
  };
}

function fileName(name: string): string {
  return `${name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'NotaBene'}.ics`;
}

/**
 * A course's timetable — or every course's — as recurring events (plan §4
 * item 1). No dialog: unlike tasks there is nothing to choose, and the save
 * panel already says where it goes. `nothing_to_export` is returned as a code
 * so the surface can say it in the student's language.
 */
export async function exportTimetableCommand(
  courseId?: string,
  destination?: string,
): Promise<CommandResult<{ path?: string; exported: number }>> {
  try {
    const courses = (await library.listCourses()).filter(
      (course) => !course.archived && (courseId === undefined || course.id === courseId),
    );
    const calendarName =
      courseId !== undefined ? (courses[0]?.name ?? 'NotaBene') : 'NotaBene';
    const built = timetableToIcs(courses, {
      calendarName,
      appVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : undefined,
    });
    if (!built.exported) {
      return fail('invalid_input', 'nothing to export', { reason: 'nothing_to_export' });
    }

    const name = fileName(calendarName);
    const target =
      destination ??
      (await dialog.saveFile({
        defaultPath: name,
        filters: [{ name: 'iCalendar', extensions: ['ics'] }],
      }));
    if (!target) return fail('cancelled', 'export cancelled');

    const result = await exporter.write({
      format: 'calendar',
      destination: target,
      suggestedName: name,
      files: [
        {
          path: name,
          contents: new Blob([built.ics], { type: 'text/calendar;charset=utf-8' }),
        },
      ],
    });
    if (!result.ok) return fail('storage_failed', result.error ?? 'export failed');
    return ok({ path: result.path, exported: built.exported });
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
}

export async function exportCalendarCommand(
  scope: CalendarExportScope,
  destination?: string,
): Promise<CommandResult<{ path?: string; exported: number; withoutDueDate: number }>> {
  try {
    const [tasks, courses] = await Promise.all([
      library.listTasks({ scope: 'live' }),
      library.listCourses(),
    ]);
    const chosen = calendarExportTasks(tasks, scope);
    if (!chosen.tasks.length) return fail('invalid_input', 'nothing to export');

    const courseNames = new Map(courses.map((course) => [course.id, course.name]));
    const parentTitles = new Map(tasks.map((task) => [task.id, task.title]));
    const calendarName =
      scope.courseId !== undefined
        ? (courseNames.get(scope.courseId) ?? 'NotaBene')
        : 'NotaBene';
    const built = tasksToIcs(chosen.tasks, {
      courseNames,
      parentTitles,
      calendarName,
      appVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : undefined,
    });

    const name = fileName(calendarName);
    const target =
      destination ??
      (await dialog.saveFile({
        defaultPath: name,
        filters: [{ name: 'iCalendar', extensions: ['ics'] }],
      }));
    if (!target) return fail('cancelled', 'export cancelled');

    const result = await exporter.write({
      format: 'calendar',
      destination: target,
      suggestedName: name,
      files: [
        {
          path: name,
          contents: new Blob([built.ics], { type: 'text/calendar;charset=utf-8' }),
        },
      ],
    });
    if (!result.ok) return fail('storage_failed', result.error ?? 'export failed');
    return ok({
      path: result.path,
      exported: built.exported,
      withoutDueDate: chosen.withoutDueDate + built.withoutDueDate,
    });
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
}

/** Pick an `.ics`, read it, and plan it against the tasks already here.
 * Writes nothing. `null` when the student cancelled the panel. */
export async function readCalendarCommand(): Promise<
  CommandResult<{ name: string; plan: CalendarPlan; timetable: TimetablePlan } | null>
> {
  let path: string | undefined;
  try {
    [path] = await dialog.openFile({
      multiple: false,
      filters: [{ name: 'iCalendar', extensions: ['ics', 'ical', 'ifb'] }],
    });
  } catch (error) {
    return fail('not_supported', String(error));
  }
  if (!path) return ok(null);
  try {
    const blob = await dialog.readFile(path);
    const text = await blob.text();
    const [existing, courses] = await Promise.all([
      library.listTasks({ scope: 'all' }),
      library.listCourses(),
    ]);
    // One read, two readings: deadlines become tasks, sessions a timetable.
    const parsed = parseIcs(text);
    const plan = planCalendarImport(parsed, existing);
    const timetable = planTimetableImport(parsed, courses);
    return ok({ name: path.split(/[\\/]/).pop() ?? path, plan, timetable });
  } catch (error) {
    if (error instanceof IcsRefusal) return fail('invalid_input', error.code);
    return fail('invalid_input', 'unreadable', String(error));
  }
}

export interface CalendarImportSummary {
  created: number;
  updated: number;
  unchanged: number;
}

/**
 * Write the planned tasks the student kept, refreshing the task views once.
 *
 * An update touches only what the calendar owns — title, details, date,
 * reminder, repetition. The course, tags, status and linked notes are the
 * student's, and a newer copy of the calendar must not undo them.
 */
export async function applyCalendarImportCommand(
  planned: readonly PlannedCalendarTask[],
  options: { courseId: string | null },
): Promise<CommandResult<CalendarImportSummary>> {
  try {
    const summary = await library.taskBatch({
      kind: 'calendar',
      courseId: options.courseId,
      rows: planned.map((task) => ({
        id: newId(),
        existingId: task.existingId,
        unchanged: task.status === 'unchanged',
        title: task.title,
        details: task.details,
        dueAt: task.dueAt,
        remindAt: task.remindAt,
        recurrence: task.recurrence,
        completed: task.event.completed,
        importKey: task.importKey,
      })),
    });
    await useLibraryStore
      .getState()
      .refreshTasks()
      .catch(() => {});
    return ok(summary);
  } catch (error) {
    return fail('storage_failed', String(error), {
      created: 0,
      updated: 0,
      unchanged: 0,
    });
  }
}

export interface TimetableImportSummary {
  added: number;
  updated: number;
  removed: number;
  coursesCreated: number;
}

/**
 * Write the sessions the student mapped to a course (plan §4 item 1).
 *
 * New courses are created first, named after their category; every touched
 * course is then written once with its whole timetable, through the same
 * validation as the course editor. Lecture notes are never touched: removing a
 * cancelled session leaves a note already taken for it where it is.
 */
export async function applyTimetableImportCommand(
  plan: TimetablePlan,
  choices: ReadonlyMap<string, GroupChoice>,
): Promise<CommandResult<TimetableImportSummary>> {
  try {
    const command = timetableCommand(plan, choices);
    const result = await library.organizationCommand(command);
    await useLibraryStore.getState().refreshCourses();
    return ok(result.timetable);
  } catch (error) {
    await useLibraryStore
      .getState()
      .refreshCourses()
      .catch(() => {});
    return fail('storage_failed', String(error));
  }
}
