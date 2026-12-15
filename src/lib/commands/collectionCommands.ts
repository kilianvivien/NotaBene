/** Shared input validation for the UI and MCP. Rust constructs the saved rows. */
import { z } from 'zod';
import { library } from '@/lib/adapters';
import {
  newId,
  NoteDocSchema,
  NoteTemplateSchema,
  SavedSearchSchema,
  type Note,
  type NoteTemplate,
  type SavedSearch,
} from '@/lib/schema';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { fail, ok, USER, type CommandContext, type CommandResult } from './types';
import { createNoteCommand } from './noteCommands';

const SavedSearchInput = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(200),
  query: z.string().max(1_000),
});

export async function saveSearchCommand(
  input: z.input<typeof SavedSearchInput>,
  _context: CommandContext = USER,
): Promise<CommandResult<SavedSearch>> {
  const parsed = SavedSearchInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid saved search', parsed.error.issues);
  }
  const result = await library.recordCommand({
    kind: 'saveSearch',
    ...parsed.data,
    id: parsed.data.id ?? newId(),
  });
  if (result.kind !== 'search')
    return fail('storage_failed', 'unexpected saved search response');
  const search = SavedSearchSchema.parse(result.value);
  await useLibraryStore.getState().refreshSavedSearches();
  return ok(search);
}

export async function deleteSavedSearchCommand(
  searchId: string,
  _context: CommandContext = USER,
): Promise<CommandResult<void>> {
  await library.deleteSavedSearch(searchId);
  await useLibraryStore.getState().refreshSavedSearches();
  return ok(undefined);
}

const TemplateInput = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(200),
  courseId: z.string().min(1).nullable().optional(),
  titlePattern: z.string().max(500).optional(),
  doc: NoteDocSchema,
  tagIds: z.array(z.string().min(1)).optional(),
});

export async function saveTemplateCommand(
  input: z.input<typeof TemplateInput>,
  _context: CommandContext = USER,
): Promise<CommandResult<NoteTemplate>> {
  const parsed = TemplateInput.safeParse(input);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid template', parsed.error.issues);
  }
  const result = await library.recordCommand({
    kind: 'saveTemplate',
    ...parsed.data,
    id: parsed.data.id ?? newId(),
    courseId: parsed.data.courseId ?? null,
    titlePattern: parsed.data.titlePattern ?? null,
    tagIds: parsed.data.tagIds ?? null,
  });
  if (result.kind !== 'template')
    return fail('storage_failed', 'unexpected template response');
  const template = NoteTemplateSchema.parse(result.value);
  await useLibraryStore.getState().refreshTemplates();
  return ok(template);
}

export async function saveNoteAsTemplateCommand(
  note: Note,
  name: string,
  global: boolean,
  context: CommandContext = USER,
): Promise<CommandResult<NoteTemplate>> {
  return saveTemplateCommand(
    {
      name,
      courseId: global ? null : note.courseId,
      titlePattern: note.title,
      doc: note.doc,
      tagIds: note.tagIds,
    },
    context,
  );
}

export async function createNoteFromTemplateCommand(
  template: NoteTemplate,
  context: CommandContext = USER,
) {
  return createNoteCommand(
    {
      title: expandTitlePattern(template.titlePattern),
      courseId: template.courseId,
      doc: template.doc,
      tagIds: template.tagIds,
    },
    context,
  );
}

export async function deleteTemplateCommand(
  templateId: string,
  _context: CommandContext = USER,
): Promise<CommandResult<void>> {
  await library.deleteTemplate(templateId);
  await useLibraryStore.getState().refreshTemplates();
  return ok(undefined);
}

function expandTitlePattern(pattern: string): string {
  const today = new Date().toISOString().slice(0, 10);
  return pattern.replaceAll('{{date}}', today);
}
