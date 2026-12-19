import { describe, expect, it } from 'vitest';
import {
  AiDiagramResponseSchema,
  CourseMeetingSchema,
  createCourse,
  createNote,
  emptyLibrary,
  MindMapSchema,
  NoteSchema,
  safeImportLibrary,
  SCHEMA_VERSION,
  TaskSchema,
  WikipediaHitSchema,
} from './index';

describe('library import', () => {
  it('round-trips long-form document metadata without a library schema migration', () => {
    const library = emptyLibrary();
    library.notes.push(
      createNote({
        doc: {
          type: 'doc',
          attrs: { writingTarget: 12_000 },
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'Claim' },
                {
                  type: 'footnote',
                  attrs: { id: 'source', kind: 'footnote', note: 'Source text' },
                },
              ],
            },
          ],
        },
      }),
    );
    const result = safeImportLibrary(library);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.library.schemaVersion).toBe(SCHEMA_VERSION);
      expect(result.library.notes[0]?.doc.attrs).toEqual({ writingTarget: 12_000 });
      expect(result.library.notes[0]?.doc.content[0]?.content?.[1]?.type).toBe(
        'footnote',
      );
    }
  });

  it('upgrades a v12 backup without adding derived vectors to the envelope', () => {
    const library = emptyLibrary();
    const result = safeImportLibrary({ ...library, schemaVersion: 12 });
    expect(result).toEqual({ ok: true, library, migratedFrom: 12 });
  });

  it('round-trips an empty library', () => {
    const result = safeImportLibrary(emptyLibrary());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.migratedFrom).toBe(SCHEMA_VERSION);
  });

  it('refuses a library from a newer build rather than guessing', () => {
    const result = safeImportLibrary({
      ...emptyLibrary(),
      schemaVersion: SCHEMA_VERSION + 1,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/newer NotaBene/);
  });

  it('rejects a library with a malformed note instead of throwing', () => {
    const library = emptyLibrary();
    // @ts-expect-error deliberately invalid: `doc` must be a document node.
    library.notes.push({ ...createNote({ title: 'broken' }), doc: 'not a doc' });

    const result = safeImportLibrary(library);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues?.length).toBeGreaterThan(0);
  });

  it('names the failing path so the restore dialog can be specific', () => {
    // Collections default to empty, but a backup with no `exportedAt` is not a
    // backup we should trust — and the caller is told exactly which field.
    const result = safeImportLibrary({ schemaVersion: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues?.[0]).toMatch(/^exportedAt:/);
  });

  it('adds the default tag color when importing a v2 library', () => {
    const library = {
      ...emptyLibrary(),
      schemaVersion: 2,
      tags: [{ id: 'tag-1', namespace: null, name: 'Important' }],
    };
    const result = safeImportLibrary(library);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.library.tags[0]?.color).toBe('#9b5c2f');
  });

  it('marks pre-agent snapshots as belonging to no run when importing v3', () => {
    const library = {
      ...emptyLibrary(),
      schemaVersion: 3,
      snapshots: [
        {
          id: 'snapshot-1',
          noteId: 'note-1',
          doc: { type: 'doc', content: [] },
          title: 'Before',
          cause: 'session',
          createdAt: new Date().toISOString(),
        },
      ],
    };
    const result = safeImportLibrary(library);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.library.snapshots[0]?.runId).toBeNull();
  });

  it('adds an empty PDF annotation layer when importing a v4 library', () => {
    const library = {
      ...emptyLibrary(),
      schemaVersion: 4,
      attachments: [
        {
          id: 'attachment-1',
          noteId: 'note-1',
          assetId: 'asset-1',
          name: 'paper.pdf',
          createdAt: new Date().toISOString(),
        },
      ],
    };
    const result = safeImportLibrary(library);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.library.attachments[0]?.annotations).toEqual([]);
  });

  it('marks pre-web-link attachments as coming from no page when importing v6', () => {
    const library = {
      ...emptyLibrary(),
      schemaVersion: 6,
      attachments: [
        {
          id: 'attachment-1',
          noteId: 'note-1',
          assetId: 'asset-1',
          name: 'paper.pdf',
          createdAt: new Date().toISOString(),
          annotations: [],
        },
      ],
    };
    const result = safeImportLibrary(library);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.library.attachments[0]?.url).toBeNull();
      expect(result.library.attachments[0]?.fetchedAt).toBeNull();
    }
  });

  it('gives a v5 library empty task collections rather than refusing it', () => {
    const { tasks: _tasks, taskNoteLinks: _links, ...v5 } = emptyLibrary();
    const result = safeImportLibrary({ ...v5, schemaVersion: 5 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.library.tasks).toEqual([]);
      expect(result.library.taskNoteLinks).toEqual([]);
      expect(result.library.schemaVersion).toBe(SCHEMA_VERSION);
    }
  });

  it('gives a v7 library an empty course vocabulary', () => {
    const { courseTerms: _terms, ...v7 } = emptyLibrary();
    const result = safeImportLibrary({ ...v7, schemaVersion: 7 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.library.courseTerms).toEqual([]);
      expect(result.library.schemaVersion).toBe(SCHEMA_VERSION);
    }
  });

  it('refuses a course term that is not a term', () => {
    const library = emptyLibrary();
    const result = safeImportLibrary({
      ...library,
      courseTerms: [
        {
          id: 'term-1',
          courseId: 'course-1',
          term: 'x'.repeat(200),
          createdAt: new Date().toISOString(),
        },
      ],
    });
    expect(result.ok).toBe(false);
  });
});

describe('schema v10: timetable and lecture notes', () => {
  const meeting = {
    id: 'meeting-1',
    weekdays: [1, 3],
    start: 10 * 60,
    end: 11 * 60 + 30,
    from: '2026-09-07',
    until: '2026-12-18',
  };

  it('opens a v9 backup with no timetable and no lecture keys', () => {
    const course = createCourse({ name: 'Droit constitutionnel' });
    const note = createNote({ title: 'Lecture', courseId: course.id });
    const { meetings: _meetings, ...v9Course } = course;
    const { lectureKey: _lectureKey, ...v9Note } = note;
    const result = safeImportLibrary({
      ...emptyLibrary(),
      schemaVersion: 9,
      courses: [v9Course],
      notes: [v9Note],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.library.courses[0]?.meetings).toEqual([]);
      expect(result.library.notes[0]?.lectureKey).toBeNull();
    }
  });

  it('fills in a meeting’s defaults', () => {
    expect(CourseMeetingSchema.parse(meeting)).toEqual({
      ...meeting,
      title: null,
      location: null,
      skip: [],
      templateId: null,
      importKey: null,
    });
  });

  it('refuses a meeting that ends before it starts, or a term that runs backwards', () => {
    expect(
      CourseMeetingSchema.safeParse({ ...meeting, end: meeting.start }).success,
    ).toBe(false);
    expect(
      CourseMeetingSchema.safeParse({ ...meeting, until: '2026-09-01' }).success,
    ).toBe(false);
  });

  it('refuses a meeting on no day, or a date that is not a day', () => {
    expect(CourseMeetingSchema.safeParse({ ...meeting, weekdays: [] }).success).toBe(
      false,
    );
    expect(CourseMeetingSchema.safeParse({ ...meeting, weekdays: [7] }).success).toBe(
      false,
    );
    expect(
      CourseMeetingSchema.safeParse({ ...meeting, skip: ['2026-13-01'] }).success,
    ).toBe(false);
    expect(
      CourseMeetingSchema.safeParse({ ...meeting, from: '2026-09-07T00:00:00Z' }).success,
    ).toBe(false);
  });
});

describe('task schema', () => {
  it('fills in defaults for a minimal task', () => {
    const parsed = TaskSchema.parse({
      id: 't1',
      title: 'Problem set 3',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    expect(parsed.status).toBe('todo');
    expect(parsed.priority).toBe('none');
    expect(parsed.courseId).toBeNull();
    expect(parsed.parentId).toBeNull();
    expect(parsed.recurrence).toBeNull();
    expect(parsed.trashedAt).toBeNull();
  });

  it('refuses a task with no title, because a blank row is not a to-do', () => {
    const result = TaskSchema.safeParse({
      id: 't1',
      title: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(result.success).toBe(false);
  });

  it('keeps a weekly recurrence with its weekdays', () => {
    const parsed = TaskSchema.parse({
      id: 't1',
      title: 'Lab report',
      recurrence: { freq: 'weekly', interval: 2, weekdays: [2, 4] },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // `monthDay` is only read for monthly rules, and a rule written before
    // schema v9 defaults it to "not anchored".
    expect(parsed.recurrence).toEqual({
      freq: 'weekly',
      interval: 2,
      weekdays: [2, 4],
      monthDay: null,
    });
  });
});

describe('note schema', () => {
  it('fills in defaults for a minimal note', () => {
    const parsed = NoteSchema.parse({
      id: 'n1',
      doc: { type: 'doc', content: [] },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    expect(parsed.courseId).toBeNull();
    expect(parsed.pinned).toBe(false);
    expect(parsed.tagIds).toEqual([]);
  });
});

describe('mind map schema', () => {
  it('accepts a graph whose edges all resolve', () => {
    const parsed = MindMapSchema.safeParse({
      title: 'Derivatives',
      nodes: [
        { id: 'a', label: 'Chain rule' },
        { id: 'b', label: 'Product rule' },
      ],
      edges: [{ from: 'a', to: 'b' }],
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects an edge pointing at a node the model invented', () => {
    const parsed = MindMapSchema.safeParse({
      title: 'Derivatives',
      nodes: [{ id: 'a', label: 'Chain rule' }],
      edges: [{ from: 'a', to: 'ghost' }],
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.message).toMatch(/unknown node/);
    }
  });
});

describe('AI diagram schema', () => {
  const valid = {
    title: 'Photosynthesis',
    kind: 'flowchart',
    mermaid: 'flowchart TD\n  A[Light] --> B[Glucose]',
  };

  it('accepts the kinds that convert to editable elements', () => {
    for (const kind of ['flowchart', 'sequence']) {
      expect(AiDiagramResponseSchema.safeParse({ ...valid, kind }).success).toBe(true);
    }
  });

  /**
   * The point of the enum. Each of these is valid Mermaid and the converter
   * accepts every one — by rasterising it into the scene, which is the single
   * outcome this feature exists to avoid. `class` is on the list because
   * Excalidraw's own dialog claims it is supported and, measured, it is not.
   */
  it('rejects a diagram type that would arrive as a flat image', () => {
    for (const kind of ['class', 'gantt', 'erDiagram', 'pie', 'stateDiagram']) {
      expect(AiDiagramResponseSchema.safeParse({ ...valid, kind }).success).toBe(false);
    }
  });

  it('rejects an empty diagram, whitespace included', () => {
    expect(AiDiagramResponseSchema.safeParse({ ...valid, mermaid: '' }).success).toBe(
      false,
    );
    expect(AiDiagramResponseSchema.safeParse({ ...valid, mermaid: '   ' }).success).toBe(
      false,
    );
    expect(AiDiagramResponseSchema.safeParse({ ...valid, title: '  ' }).success).toBe(
      false,
    );
  });
});

describe('the Wikipedia search schema', () => {
  const hit = {
    title: 'HATVP',
    url: 'https://fr.wikipedia.org/wiki/HATVP',
  };

  it('accepts an article on any language edition', () => {
    for (const host of ['fr.wikipedia.org', 'zh-yue.wikipedia.org', 'wikipedia.org']) {
      expect(
        WikipediaHitSchema.safeParse({ ...hit, url: `https://${host}/wiki/X` }).success,
      ).toBe(true);
    }
  });

  /**
   * The reason this schema does not use `z.string().url()`: that accepts every
   * one of these, and one of the two things the dialog does with an address is
   * write it into a note as an `href`, which never reaches Rust's guard.
   */
  it('refuses an address that is a URL but not an article', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'http://fr.wikipedia.org/wiki/X',
      'https://wikipedia.org.evil.com/wiki/X',
      'https://evil.com/wiki/X',
      'not a url at all',
    ]) {
      expect(WikipediaHitSchema.safeParse({ ...hit, url }).success, url).toBe(false);
    }
  });
});
