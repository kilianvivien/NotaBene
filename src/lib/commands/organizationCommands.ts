/** Courses, sections, and tags — the shape of the library rather than its
 * contents. Same contract as `noteCommands`: validate, write, refresh. */
import { z } from 'zod';
import { library } from '@/lib/adapters';
import {
  COURSE_COLORS,
  CourseSchema,
  createCourse,
  createSection,
  newId,
  SectionSchema,
  TagSchema,
  TAG_NAMESPACES,
  DEFAULT_TAG_COLOR,
  type Course,
  type Section,
  type Tag,
  type Note,
} from '@/lib/schema';
import { syncLibrary } from '@/lib/state/libraryChanges';
import { invalidateVocabulary } from '@/lib/vocabulary/cache';
import {
  cancelledIfRequested,
  fail,
  ok,
  USER,
  type CommandContext,
  type CommandResult,
} from './types';
import { updateNoteCommand } from './noteCommands';

const CreateCourseInput = z.object({
  name: z.string().min(1).max(200),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  icon: z.string().max(8).optional(),
  professor: z.string().max(200).optional(),
  semester: z.string().max(100).optional(),
  credits: z.number().int().nonnegative().optional(),
  schedule: z.string().max(200).optional(),
});
export type CreateCourseInput = z.infer<typeof CreateCourseInput>;

export async function createCourseCommand(
  input: CreateCourseInput,
  context: CommandContext = USER,
): Promise<CommandResult<Course>> {
  const cancelled = cancelledIfRequested<Course>(context);
  if (cancelled) return cancelled;
  const parsed = CreateCourseInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid course input', parsed.error.issues);
  }

  const result = await library.organizationCommand({
    kind: 'createCourse',
    course: createCourse(parsed.data),
    palette: parsed.data.color ? [] : [...COURSE_COLORS],
  });
  await syncLibrary('courses');
  return ok(CourseSchema.parse(result.courses[0]));
}

export async function updateCourseCommand(
  course: Course,
  _context: CommandContext = USER,
): Promise<CommandResult<Course>> {
  const parsed = CourseSchema.safeParse(course);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid course input', parsed.error.issues);
  }
  const result = await library.organizationCommand({
    kind: 'updateCourse',
    course: parsed.data,
  });
  await syncLibrary('courses');
  return ok(CourseSchema.parse(result.courses[0]));
}

export async function deleteCourseCommand(
  courseId: string,
  _context: CommandContext = USER,
): Promise<CommandResult<void>> {
  await library.deleteCourse(courseId);
  // Its curated terms went with it, and its notes now complete from the
  // library-wide vocabulary instead.
  invalidateVocabulary(courseId);
  await syncLibrary('courseDeleted');
  return ok(undefined);
}

export async function reorderCoursesCommand(
  orderedIds: string[],
  _context: CommandContext = USER,
): Promise<CommandResult<void>> {
  await library.organizationCommand({ kind: 'reorderCourses', ids: orderedIds });
  await syncLibrary('courses');
  return ok(undefined);
}

export async function createSectionCommand(
  input: { courseId: string; name: string },
  context: CommandContext = USER,
): Promise<CommandResult<Section>> {
  const cancelled = cancelledIfRequested<Section>(context);
  if (cancelled) return cancelled;
  if (!input.name.trim()) return fail('invalid_input', 'section name is required');

  const result = await library.organizationCommand({
    kind: 'createSection',
    section: createSection(input),
  });
  await syncLibrary({ sections: input.courseId });
  return ok(SectionSchema.parse(result.sections[0]));
}

export async function updateSectionCommand(
  section: Section,
  _context: CommandContext = USER,
): Promise<CommandResult<Section>> {
  const parsed = SectionSchema.safeParse(section);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid section input', parsed.error.issues);
  }
  await library.organizationCommand({ kind: 'updateSection', section: parsed.data });
  await syncLibrary({ sections: parsed.data.courseId });
  return ok(parsed.data);
}

export async function deleteSectionCommand(
  section: Section,
  _context: CommandContext = USER,
): Promise<CommandResult<void>> {
  await library.deleteSection(section.id);
  await syncLibrary({ sections: section.courseId }, 'sectionDeleted');
  return ok(undefined);
}

export async function reorderSectionsCommand(
  courseId: string,
  orderedIds: string[],
  _context: CommandContext = USER,
): Promise<CommandResult<void>> {
  await library.organizationCommand({
    kind: 'reorderSections',
    courseId,
    ids: orderedIds,
  });
  await syncLibrary({ sections: courseId });
  return ok(undefined);
}

const TagInput = z.object({
  name: z.string().min(1).max(100),
  namespace: z.enum(TAG_NAMESPACES).nullable().optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional(),
});

/**
 * Get-or-create a tag. Tags are global and matched case-insensitively within a
 * namespace, so `topic:Calculus` and `topic:calculus` stay one tag rather than
 * quietly splitting a student's filters in two.
 */
export async function ensureTagCommand(
  input: z.input<typeof TagInput>,
  context: CommandContext = USER,
): Promise<CommandResult<Tag>> {
  const cancelled = cancelledIfRequested<Tag>(context);
  if (cancelled) return cancelled;
  const parsed = TagInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid tag input', parsed.error.issues);
  }

  const plan = await library.organizationCommand({
    kind: 'ensureTags',
    tags: [candidateTag(parsed.data)],
  });
  if (plan.tags.length) await syncLibrary('tags');
  return ok(TagSchema.parse(plan.resolved[0]));
}

function candidateTag(input: z.infer<typeof TagInput>): Tag {
  return {
    id: newId(),
    namespace: input.namespace ?? null,
    name: input.name,
    color: input.color ?? DEFAULT_TAG_COLOR,
  };
}

/**
 * `ensureTagCommand` for many tags at once: one read of the tag list, one
 * refresh at the end. An imported vault arrives with dozens of tags, and the
 * single-tag command re-lists and refreshes for each.
 *
 * Returns ids keyed by `tagKey`. Invalid inputs are left out rather than
 * failing the batch — one unusable tag must not cost a vault its notes.
 */
export async function ensureTagsCommand(
  inputs: z.input<typeof TagInput>[],
  context: CommandContext = USER,
): Promise<CommandResult<Map<string, string>>> {
  const cancelled = cancelledIfRequested<Map<string, string>>(context);
  if (cancelled) return cancelled;
  const tags = new Map<string, Tag>();
  for (const input of inputs) {
    const parsed = TagInput.safeParse(input);
    if (!parsed.success) continue;
    const key = tagKey(parsed.data.namespace ?? null, parsed.data.name);
    if (!tags.has(key)) tags.set(key, candidateTag(parsed.data));
  }
  try {
    const plan = await library.organizationCommand({
      kind: 'ensureTags',
      tags: [...tags.values()],
    });
    if (plan.tags.length) await syncLibrary('tags');
    return ok(new Map([...tags.keys()].map((key, i) => [key, plan.resolved[i]!.id])));
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

/** How `ensureTagsCommand` keys its result: case-insensitive within a
 * namespace, like the tags themselves. */
export function tagKey(namespace: string | null, name: string): string {
  return `${namespace ?? ''}:${name.trim().toLocaleLowerCase()}`;
}

export async function mergeTagsCommand(
  fromTagId: string,
  intoTagId: string,
  _context: CommandContext = USER,
): Promise<CommandResult<void>> {
  if (fromTagId === intoTagId)
    return fail('invalid_input', 'cannot merge a tag into itself');
  await library.mergeTags(fromTagId, intoTagId);
  await syncLibrary('tagLinks');
  return ok(undefined);
}

export async function updateTagCommand(
  tag: Tag,
  _context: CommandContext = USER,
): Promise<CommandResult<Tag>> {
  const parsed = TagSchema.safeParse(tag);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid tag input', parsed.error.issues);
  }
  try {
    await library.organizationCommand({ kind: 'updateTag', tag: parsed.data });
  } catch (error) {
    return fail('storage_failed', String(error));
  }
  await syncLibrary('tags');
  return ok(parsed.data);
}

export async function deleteTagCommand(
  tagId: string,
  _context: CommandContext = USER,
): Promise<CommandResult<void>> {
  await library.deleteTag(tagId);
  await syncLibrary('tagLinks');
  return ok(undefined);
}

const OrganizeNotesInput = z
  .object({
    createSection: z
      .object({
        courseId: z.string().min(1),
        name: z.string().trim().min(1).max(200),
      })
      .optional(),
    moves: z
      .array(
        z.object({
          noteId: z.string().min(1),
          baseUpdatedAt: z.string().datetime(),
          courseId: z.string().nullable().optional(),
          sectionId: z.string().nullable().optional(),
        }),
      )
      .max(500)
      .default([]),
  })
  .refine((value) => value.createSection !== undefined || value.moves.length > 0, {
    message: 'createSection or at least one move is required',
  });

export type OrganizeNotesInput = z.input<typeof OrganizeNotesInput>;

/**
 * Create a section and/or file notes under courses and sections.
 *
 * Every target is validated before the first mutation so a stale bulk request
 * fails as a whole instead of moving half a study set. Writes themselves still
 * go through `updateNoteCommand`, preserving agent snapshots and cache refresh.
 */
/**
 * Whether a move's `sectionId` means the section this same call creates.
 * `"new"` is the documented spelling; the section's own name is what models
 * write unprompted — two of four measured did, and one invented
 * "placeholder" — because the id does not exist until the call has run.
 */
export function refersToNewSection(
  sectionId: string | null | undefined,
  createSection: { name: string } | undefined,
): boolean {
  if (!sectionId || !createSection) return false;
  const said = sectionId.trim().toLowerCase();
  return said === 'new' || said === createSection.name.trim().toLowerCase();
}

export async function organizeNotesCommand(
  input: OrganizeNotesInput,
  context: CommandContext = USER,
): Promise<CommandResult<{ createdSection: Section | null; movedNotes: Note[] }>> {
  const cancelled = cancelledIfRequested<{
    createdSection: Section | null;
    movedNotes: Note[];
  }>(context);
  if (cancelled) return cancelled;
  const parsed = OrganizeNotesInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid organization input', parsed.error.issues);
  }

  const courses = await library.listCourses();
  const courseIds = new Set(courses.map((course) => course.id));
  if (parsed.data.createSection && !courseIds.has(parsed.data.createSection.courseId)) {
    return fail('not_found', `no course ${parsed.data.createSection.courseId}`);
  }

  const prepared: {
    note: Note;
    move: (typeof parsed.data.moves)[number];
    courseId: string | null;
    intoNewSection: boolean;
  }[] = [];
  for (const move of parsed.data.moves) {
    const stopped = cancelledIfRequested<{
      createdSection: Section | null;
      movedNotes: Note[];
    }>(context);
    if (stopped) return stopped;
    const note = await library.getNote(move.noteId);
    if (!note) return fail('not_found', `no note ${move.noteId}`);
    if (move.baseUpdatedAt !== note.updatedAt) {
      return fail('conflict', 'a note changed after it was read', {
        noteId: note.id,
        expectedUpdatedAt: move.baseUpdatedAt,
        actualUpdatedAt: note.updatedAt,
      });
    }
    const courseId = move.courseId === undefined ? note.courseId : move.courseId;
    if (courseId !== null && !courseIds.has(courseId)) {
      return fail('not_found', `no course ${courseId}`);
    }
    let intoNewSection = false;
    if (move.sectionId) {
      if (!courseId) {
        return fail('invalid_input', 'a section requires a course', {
          noteId: note.id,
          sectionId: move.sectionId,
        });
      }
      const sections = await library.listSections(courseId);
      if (!sections.some((section) => section.id === move.sectionId)) {
        intoNewSection =
          courseId === parsed.data.createSection?.courseId &&
          refersToNewSection(move.sectionId, parsed.data.createSection);
        if (!intoNewSection) {
          return fail(
            'not_found',
            `no section ${move.sectionId}; to move a note into the section this call creates, use sectionId "new"`,
          );
        }
      }
    }
    prepared.push({ note, move, courseId, intoNewSection });
  }

  let createdSection: Section | null = null;
  if (parsed.data.createSection) {
    const result = await createSectionCommand(parsed.data.createSection, context);
    if (!result.ok) return result;
    createdSection = result.value;
  }

  const movedNotes: Note[] = [];
  for (const { note, move, courseId, intoNewSection } of prepared) {
    const stopped = cancelledIfRequested<{
      createdSection: Section | null;
      movedNotes: Note[];
    }>(context);
    if (stopped) return stopped;
    const result = await updateNoteCommand(
      {
        noteId: note.id,
        baseUpdatedAt: move.baseUpdatedAt,
        courseId,
        sectionId: intoNewSection
          ? createdSection!.id
          : move.sectionId === undefined
            ? move.courseId !== undefined && move.courseId !== note.courseId
              ? null
              : note.sectionId
            : move.sectionId,
      },
      context,
    );
    if (!result.ok) return result;
    movedNotes.push(result.value);
  }

  return ok({ createdSection, movedNotes });
}
