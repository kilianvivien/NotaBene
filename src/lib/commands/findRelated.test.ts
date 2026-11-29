/**
 * `find_related` (plan §5 item 1) through the agent's executor, so the scope
 * narrowing is exercised along with the read.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import type { AgentRunRecord, AgentScope, DocNode, NoteDoc } from '@/lib/schema';
import { useAgentStore } from '@/lib/state/agentStore';
import { executeAgentTool } from './agentCommands';
import { createCourseCommand } from './organizationCommands';
import { createNoteCommand } from './noteCommands';
import { findRelatedForToolCommand } from './relatedCommands';

function paragraph(...content: DocNode[]): DocNode {
  return { type: 'paragraph', content };
}
const text = (value: string): DocNode => ({ type: 'text', text: value });
const link = (noteId: string, title: string): DocNode => ({
  type: 'wikiLink',
  attrs: { noteId, title },
});
const doc = (...content: DocNode[]): NoteDoc => ({ type: 'doc', content });

async function note(title: string, body: NoteDoc, courseId?: string) {
  const created = await createNoteCommand({ title, doc: body, courseId });
  if (!created.ok) throw new Error(created.message);
  return created.value;
}

function run(scope: AgentScope): AgentRunRecord {
  return {
    id: `related-${Math.random()}`,
    instruction: 'What relates to this?',
    scope,
    plan: {
      summary: 'Test',
      noteReferences: [],
      steps: [{ description: 'Read', expectedTools: ['find_related'], noteIds: [] }],
    },
    budget: { tokenCeiling: 1_000_000, toolCallCeiling: 10, wallClockMs: 10_000 },
    status: 'running',
    calls: [],
    touchedNotes: [],
    undoJournal: {
      notesBefore: [],
      createdNoteIds: [],
      createdCourses: [],
      createdSections: [],
      createdTagIds: [],
      tagsBeforeRename: [],
    },
    tokensUsed: 0,
    startedAt: new Date().toISOString(),
    completedAt: null,
  };
}

const PHOTOSYNTHESIS =
  'Rubisco fixes carbon in the stroma; the thylakoid membrane holds the light reactions and chlorophyll.';

beforeEach(() => {
  memoryLibraryAdapter.reset();
  localStorage.clear();
  useAgentStore.setState({ runs: [], activeRunId: null });
});

describe('find_related', () => {
  it('gives every row its reason: links both ways, mentions, and shared terms', async () => {
    const target = await note('Chloroplast', doc(paragraph(text('An organelle.'))));
    const subject = await note(
      'Photosynthesis',
      doc(
        paragraph(text(PHOTOSYNTHESIS)),
        paragraph(text('See '), link(target.id, 'Chloroplast')),
      ),
    );
    const backlinker = await note(
      'Plant cells',
      doc(paragraph(text('Built around '), link(subject.id, 'Photosynthesis'))),
    );
    const mentioner = await note(
      'Exam topics',
      doc(paragraph(text('Revise Photosynthesis before Friday.'))),
    );
    const similar = await note(
      'Calvin cycle',
      doc(
        paragraph(
          text(
            'Rubisco in the stroma; the thylakoid supplies energy, chlorophyll absorbs.',
          ),
        ),
      ),
    );
    await note(
      'Unrelated',
      doc(paragraph(text('Medieval trade routes across the Baltic.'))),
    );

    const result = await findRelatedForToolCommand({ noteId: subject.id });
    if (!result.ok) throw new Error(result.message);
    const byId = new Map(result.value.related.map((row) => [row.noteId, row]));

    expect(byId.get(target.id)?.reason).toBe('links_to');
    expect(byId.get(backlinker.id)?.reason).toBe('linked_from');
    expect(byId.get(mentioner.id)?.reason).toBe('mentioned_by');
    expect(byId.get(similar.id)).toMatchObject({ reason: 'shares_terms' });
    expect(byId.get(similar.id)?.terms?.length).toBeGreaterThanOrEqual(2);
    expect(result.value.related.some((row) => row.title === 'Unrelated')).toBe(false);
    // Each note once, under its strongest reason.
    expect(new Set(result.value.related.map((row) => row.noteId)).size).toBe(
      result.value.related.length,
    );
  });

  it('leaves out trashed and archived notes, and reports a trashed subject as missing', async () => {
    const target = await note('Chloroplast', doc(paragraph(text('An organelle.'))));
    const subject = await note(
      'Photosynthesis',
      doc(paragraph(link(target.id, 'Chloroplast'))),
    );
    await memoryLibraryAdapter.upsertNote({ ...target, archived: true });
    const result = await findRelatedForToolCommand({ noteId: subject.id });
    expect(result).toMatchObject({ ok: true, value: { related: [], total: 0 } });

    await memoryLibraryAdapter.upsertNote({
      ...subject,
      trashedAt: new Date().toISOString(),
    });
    expect(await findRelatedForToolCommand({ noteId: subject.id })).toMatchObject({
      ok: false,
      code: 'not_found',
    });
  });

  it('tells a course-scoped run only about notes in its course', async () => {
    const biology = await createCourseCommand({ name: 'Biology' });
    if (!biology.ok) throw new Error(biology.message);
    const inside = await note(
      'Chloroplast',
      doc(paragraph(text('An organelle.'))),
      biology.value.id,
    );
    const outside = await note('Diary', doc(paragraph(text('Private.'))));
    const subject = await note(
      'Photosynthesis',
      doc(
        paragraph(
          link(inside.id, 'Chloroplast'),
          text(' and '),
          link(outside.id, 'Diary'),
        ),
      ),
      biology.value.id,
    );

    const result = await executeAgentTool(
      run({ kind: 'course', courseId: biology.value.id }),
      'find_related',
      { noteId: subject.id },
      new AbortController().signal,
    );
    if (!result.ok) throw new Error(result.message);
    const rows = (result.value as { related: { noteId: string }[] }).related;
    expect(rows.map((row) => row.noteId)).toEqual([inside.id]);
  });

  it('will not read a note outside a selection', async () => {
    const allowed = await note('Allowed', doc(paragraph(text('Here.'))));
    const secret = await note('Diary', doc(paragraph(text('Private.'))));
    const result = await executeAgentTool(
      run({ kind: 'selection', noteIds: [allowed.id] }),
      'find_related',
      { noteId: secret.id },
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
  });
});
