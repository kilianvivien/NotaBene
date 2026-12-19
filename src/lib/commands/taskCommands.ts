/**
 * Task writes.
 *
 * Same shape as the rest of the command layer: validate at the trust boundary,
 * write through the adapter, then refresh the read cache. The Tasks view, the
 * inspector, the MCP server and the in-app agent all come through here, which is
 * what makes an agent-created assignment indistinguishable from a typed one.
 *
 * Rust plans the transition for both adapters. SQLite applies the whole
 * plan in the transaction that read the task.
 */
import { syncLibrary } from '@/lib/state/libraryChanges';
import { z } from 'zod';
import { library } from '@/lib/adapters';
import type { TaskQuery } from '@/lib/adapters';
import {
  createTask,
  TaskSchema,
  RecurrenceSchema,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type Task,
} from '@/lib/schema';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { useUiStore } from '@/lib/state/uiStore';
import type { TaskCommand } from '@/lib/adapters/library/wire.generated';
import {
  cancelledIfRequested,
  fail,
  ok,
  USER,
  type CommandContext,
  type CommandResult,
} from './types';

async function refreshTasks(): Promise<void> {
  await syncLibrary('tasks');
}

const isoDateTime = z.string().datetime({ offset: true });

const CreateTaskInput = z.object({
  title: z.string().trim().min(1).max(500),
  details: z.string().max(10_000).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  courseId: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  tagIds: z.array(z.string()).optional(),
  dueAt: isoDateTime.nullable().optional(),
  remindAt: isoDateTime.nullable().optional(),
  recurrence: RecurrenceSchema.nullable().optional(),
  /** Notes to link the new task to, as `manual` links. */
  noteIds: z.array(z.string()).optional(),
});
export type CreateTaskInput = z.input<typeof CreateTaskInput>;

export async function createTaskCommand(
  input: CreateTaskInput,
  context: CommandContext = USER,
): Promise<CommandResult<Task>> {
  const cancelled = cancelledIfRequested<Task>(context);
  if (cancelled) return cancelled;
  const parsed = CreateTaskInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid task input', parsed.error.issues);
  }

  const { noteIds = [], ...fields } = parsed.data;
  const result = await runTask({ kind: 'create', task: createTask(fields), noteIds });
  if (result.ok) await refreshTasks().catch(() => {});
  return result;
}

async function runTask(command: TaskCommand): Promise<CommandResult<Task>> {
  try {
    const result = await library.taskCommand(command);
    if ('Ok' in result) return ok(TaskSchema.parse(result.Ok.task));
    const error = result.Err;
    if (error.code === 'conflict')
      return fail('conflict', 'the task changed after it was read', {
        expectedUpdatedAt: error.expected,
        actualUpdatedAt: error.actual,
      });
    return fail(error.code, error.message);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

const UpdateTaskInput = z.object({
  taskId: z.string().min(1),
  /**
   * Optimistic-concurrency guard used by external writers. When supplied, the
   * write only lands if the task is still the version the caller read.
   */
  baseUpdatedAt: z.string().datetime({ offset: true }).optional(),
  title: z.string().trim().min(1).max(500).optional(),
  details: z.string().max(10_000).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  courseId: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  tagIds: z.array(z.string()).optional(),
  dueAt: isoDateTime.nullable().optional(),
  remindAt: isoDateTime.nullable().optional(),
  remindedAt: isoDateTime.nullable().optional(),
  recurrence: RecurrenceSchema.nullable().optional(),
  order: z.number().int().nonnegative().optional(),
});
export type UpdateTaskInput = z.input<typeof UpdateTaskInput>;

/** The refresh-free half, so a bulk caller can write N tasks and refresh once. */
export async function applyTaskUpdate(
  input: UpdateTaskInput,
  context: CommandContext = USER,
): Promise<CommandResult<Task>> {
  const cancelled = cancelledIfRequested<Task>(context);
  if (cancelled) return cancelled;
  const parsed = UpdateTaskInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid task input', parsed.error.issues);
  }

  const { taskId, baseUpdatedAt, ...patch } = parsed.data;
  return runTask({ kind: 'update', taskId, baseUpdatedAt: baseUpdatedAt ?? null, patch });
}

export async function updateTaskCommand(
  input: UpdateTaskInput,
  context: CommandContext = USER,
): Promise<CommandResult<Task>> {
  const result = await applyTaskUpdate(input, context);
  if (result.ok) await syncLibrary({ taskUpdated: result.value.id });
  return result;
}

const CompleteTaskInput = z.object({
  taskId: z.string().min(1),
  baseUpdatedAt: z.string().datetime({ offset: true }).optional(),
  /** `false` reopens a completed task. */
  done: z.boolean().default(true),
});
export type CompleteTaskInput = z.input<typeof CompleteTaskInput>;

/**
 * Tick a task off.
 *
 * Separate from `updateTaskCommand` because two things happen here that a plain
 * status write must not do: completing a parent closes its subtasks, and
 * completing a recurring task rolls it forward rather than closing it.
 */
export async function completeTaskCommand(
  input: CompleteTaskInput,
  context: CommandContext = USER,
): Promise<CommandResult<Task>> {
  const cancelled = cancelledIfRequested<Task>(context);
  if (cancelled) return cancelled;
  const parsed = CompleteTaskInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid task input', parsed.error.issues);
  }

  const { taskId, baseUpdatedAt, done } = parsed.data;
  const result = await runTask({
    kind: 'complete',
    taskId,
    baseUpdatedAt: baseUpdatedAt ?? null,
    done,
  });
  if (result.ok) await refreshTasks();
  return result;
}

export async function trashTasksCommand(
  taskIds: string[],
  context: CommandContext = USER,
): Promise<CommandResult<number>> {
  const cancelled = cancelledIfRequested<number>(context);
  if (cancelled) return cancelled;
  if (!taskIds.length) return fail('invalid_input', 'nothing to trash');

  try {
    await library.trashTasks(taskIds);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
  await refreshTasks();
  return ok(taskIds.length);
}

export async function restoreTasksCommand(
  taskIds: string[],
  context: CommandContext = USER,
): Promise<CommandResult<number>> {
  const cancelled = cancelledIfRequested<number>(context);
  if (cancelled) return cancelled;
  if (!taskIds.length) return fail('invalid_input', 'nothing to restore');

  try {
    await library.restoreTasks(taskIds);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
  await refreshTasks();
  return ok(taskIds.length);
}

/**
 * Empty the task half of Trash, on the same retention the note half uses. Not
 * reachable from MCP — permanent deletion is the app's alone.
 *
 * `trashedBefore` is what lets Empty Trash pass `now` and take everything: the
 * note half is emptied by the same one-cutoff call, so the two halves of one
 * bin cannot end up on different rules.
 */
export async function purgeTrashedTasksCommand(
  trashedBefore?: string,
): Promise<CommandResult<number>> {
  const { trashRetentionDays } = useSettingsStore.getState().settings;
  const cutoff =
    trashedBefore ??
    new Date(Date.now() - Math.max(0, trashRetentionDays) * 86_400_000).toISOString();
  try {
    const removed = await library.purgeTrashedTasks(cutoff);
    // A purged task can be the one the Tasks pane is showing.
    const ui = useUiStore.getState();
    if (ui.selectedTaskId && !(await library.getTask(ui.selectedTaskId))) {
      ui.selectTask(null);
    }
    await refreshTasks();
    return ok(removed);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

const LinkTaskInput = z.object({
  taskId: z.string().min(1),
  noteId: z.string().min(1),
  /** `false` detaches. Only `manual` links are ever touched. */
  linked: z.boolean().default(true),
});
export type LinkTaskInput = z.input<typeof LinkTaskInput>;

export async function linkTaskToNoteCommand(
  input: LinkTaskInput,
  context: CommandContext = USER,
): Promise<CommandResult<string[]>> {
  const cancelled = cancelledIfRequested<string[]>(context);
  if (cancelled) return cancelled;
  const parsed = LinkTaskInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid link input', parsed.error.issues);
  }

  const task = await library.getTask(parsed.data.taskId);
  if (!task) return fail('not_found', `no task ${parsed.data.taskId}`);
  const note = await library.getNote(parsed.data.noteId);
  if (!note) return fail('not_found', `no note ${parsed.data.noteId}`);

  let next: string[];
  try {
    next = await library.editTaskLink(task.id, note.id, parsed.data.linked);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
  await syncLibrary('taskLinks');
  return ok(next);
}

/** Read helper shared by the Tasks view and the agent's `list_tasks`. */
export async function listTasksCommand(
  query: TaskQuery = {},
  context: CommandContext = USER,
): Promise<CommandResult<Task[]>> {
  const cancelled = cancelledIfRequested<Task[]>(context);
  if (cancelled) return cancelled;
  try {
    return ok(await library.listTasks(query));
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}
