/**
 * The web demo's sample library. Written through the same commands as a
 * student's own notes, and only ever into the in-memory library.
 */
import { markdownToDoc } from '@/editor/markdown';
import type { DemoCourseId, DemoNote } from '@/lib/demo/types';
import i18n from '@/lib/i18n';
import { mindMapToSvg } from '@/lib/mindmap/layout';
import type { NoteDoc } from '@/lib/schema';
import { useEditorStore } from '@/lib/state/editorStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { useUiStore } from '@/lib/state/uiStore';
import { createNotesCommand, updateNoteCommand } from './noteCommands';
import {
  createCourseCommand,
  createSectionCommand,
  ensureTagsCommand,
  tagKey,
} from './organizationCommands';
import { completeTaskCommand, createTaskCommand } from './taskCommands';
import { fail, ok, type CommandResult } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

function demoDoc(note: DemoNote): NoteDoc {
  const doc = markdownToDoc(note.markdown);
  if (!note.map) return doc;
  const { title, root, branches } = note.map;
  const data = {
    title,
    nodes: [
      { id: 'root', label: root },
      ...branches.map((label, index) => ({ id: `b${index}`, label })),
    ],
    edges: branches.map((_, index) => ({ from: 'root', to: `b${index}` })),
  };
  return {
    ...doc,
    content: [
      ...doc.content,
      { type: 'mindMap', attrs: { data, svg: mindMapToSvg(data), title } },
    ],
  };
}

/** Local midnight, which is what an all-day due date is. */
function dueDate(daysFromNow: number): string {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() + daysFromNow);
  return day.toISOString();
}

function unwrap<T>(result: CommandResult<T>): T {
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

export async function seedDemoLibraryCommand(): Promise<CommandResult<string>> {
  try {
    const { demoLibrary } = i18n.language.startsWith('fr')
      ? await import('@/lib/demo/fr')
      : await import('@/lib/demo/en');

    const courses = new Map<DemoCourseId, string>();
    for (const [key, course] of Object.entries(demoLibrary.courses)) {
      courses.set(key as DemoCourseId, unwrap(await createCourseCommand(course)).id);
    }

    const sections = new Map<string, string>();
    for (const { course, section } of demoLibrary.notes) {
      if (!course || !section || sections.has(`${course}/${section}`)) continue;
      const created = await createSectionCommand({
        courseId: courses.get(course)!,
        name: section,
      });
      sections.set(`${course}/${section}`, unwrap(created).id);
    }

    const tags = unwrap(
      await ensureTagsCommand(demoLibrary.notes.flatMap((note) => note.tags ?? [])),
    );

    const now = Date.now();
    unwrap(
      await createNotesCommand(
        demoLibrary.notes.map((note, index) => {
          // Minutes apart, so notes edited the same day keep a fixed order.
          const edited = new Date(
            now - note.daysAgo * DAY_MS - index * 60_000,
          ).toISOString();
          return {
            id: note.id,
            title: note.title,
            doc: demoDoc(note),
            courseId: note.course && courses.get(note.course)!,
            sectionId: note.section
              ? sections.get(`${note.course}/${note.section}`)!
              : null,
            tagIds: (note.tags ?? []).map(({ namespace, name }) =>
              tags.get(tagKey(namespace, name))!,
            ),
            createdAt: edited,
            updatedAt: edited,
          };
        }),
      ),
    );

    for (const note of demoLibrary.notes) {
      if (note.pinned) unwrap(await updateNoteCommand({ noteId: note.id, pinned: true }));
    }

    for (const task of demoLibrary.tasks) {
      const dueAt = dueDate(task.dueIn);
      const created = unwrap(
        await createTaskCommand({
          title: task.title,
          courseId: courses.get(task.course),
          priority: task.priority,
          dueAt,
          recurrence: task.weekly
            ? { freq: 'weekly', interval: 1, weekdays: [new Date(dueAt).getDay()] }
            : null,
          noteIds: task.notes,
        }),
      );
      if (task.done) unwrap(await completeTaskCommand({ taskId: created.id }));
    }

    const first = demoLibrary.notes[0]!.id;
    await useSettingsStore.getState().update({ onboardingCompleted: true });
    useUiStore.getState().selectNote(first);
    await useEditorStore.getState().openNote(first);
    return ok(first);
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
}
