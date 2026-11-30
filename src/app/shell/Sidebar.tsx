import { useCallback, useState } from 'react';
import {
  Archive,
  BookText,
  CalendarClock,
  ChevronRight,
  FilePlus2,
  Files,
  FileStack,
  FolderPlus,
  Inbox,
  ListTodo,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings2,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ContextMenu, GlassIconButton, type ContextPoint } from '@/components/glass';
import { dialog } from '@/lib/adapters';
import {
  createNoteCommand,
  createNoteFromTemplateCommand,
  createSectionCommand,
  deleteCourseCommand,
  deleteSavedSearchCommand,
  deleteSectionCommand,
  deleteTagCommand,
  deleteTemplateCommand,
  archiveNotesCommand,
  emptyTrashCommand,
  exportTimetable,
  fileNotesCommand,
  reorderCoursesCommand,
  reorderSectionsCommand,
  saveNoteAsTemplateCommand,
  tagNotesCommand,
  trashNotesCommand,
  updateNoteCommand,
  updateSectionCommand,
} from '@/lib/commands';
import { taskCounts as countTasks } from '@/app/tasks/taskGrouping';
import { tagLabel } from '@/lib/notes/tagLabel';
import type { Course, NoteTemplate, SavedSearch, Section, Tag } from '@/lib/schema';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { selectionFor, useUiStore, type ViewKind } from '@/lib/state/uiStore';
import { cn } from '@/lib/utils/cn';
import {
  CourseDialog,
  NameDialog,
  SavedSearchDialog,
  TagManagerDialog,
} from '@/app/organization/OrganizationModals';
import { endDrag, startDrag, useDropTarget } from './dnd';
import { NowLine } from './NowLine';

interface SmartView {
  view: ViewKind;
  icon: LucideIcon;
  labelKey: string;
}

/**
 * What the student is working in today.
 *
 * Tasks belongs here rather than at the end of one long list: it was landing
 * next to Trash, which put the feature people open every morning in the
 * put-away group and read as an afterthought.
 */
const WORKING_VIEWS: SmartView[] = [
  { view: { kind: 'all' }, icon: Files, labelKey: 'sidebar.allNotes' },
  { view: { kind: 'inbox' }, icon: Inbox, labelKey: 'sidebar.inbox' },
  { view: { kind: 'pinned' }, icon: Pin, labelKey: 'sidebar.pinned' },
];

/** The one row that is not a note query, and the only one carrying a count. */
const TASKS_VIEW: SmartView = {
  view: { kind: 'tasks' },
  icon: ListTodo,
  labelKey: 'sidebar.tasks',
};

/** Put away rather than in play. Kept below a rule, for the same reason. */
const ARCHIVE_VIEWS: SmartView[] = [
  { view: { kind: 'archived' }, icon: Archive, labelKey: 'sidebar.archived' },
  { view: { kind: 'trash' }, icon: Trash2, labelKey: 'sidebar.trash' },
];

function sameView(a: ViewKind, b: ViewKind): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'course' && b.kind === 'course') {
    return a.courseId === b.courseId && a.sectionId === b.sectionId;
  }
  if (a.kind === 'tag' && b.kind === 'tag') return a.tagId === b.tagId;
  if (a.kind === 'savedSearch' && b.kind === 'savedSearch') {
    return a.savedSearchId === b.savedSearchId;
  }
  // The library-wide Tasks row must not light up while a course's tasks are on
  // screen, and vice versa.
  if (a.kind === 'tasks' && b.kind === 'tasks') return a.courseId === b.courseId;
  return true;
}

const rowClass =
  'group flex h-7 w-full items-center gap-2 rounded-nb-xs px-2 text-[13px] transition-colors duration-[var(--nb-t-fast)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--nb-accent-ring)]';

/** How a row looks while an acceptable note is hovering over it. Deliberately
 * loud — a drop target you have to squint at is a drop target that gets missed,
 * and a mis-drop files a note somewhere the student will not look for it. */
const dropClass =
  'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)] ring-1 ring-inset ring-[var(--nb-accent)]';

/** What each smart view does with a note dropped on it. `null` means the view
 * has no sensible answer — "all notes" is not a place.
 *
 * Every one takes the whole selection when the dragged note is part of one:
 * dragging eleven highlighted notes onto a course and having one of them move
 * is the failure this expansion exists to prevent. `selectionFor` decides,
 * so the rule is the same here as in the note list's context menu. */
function smartViewDrop(view: ViewKind): ((noteId: string) => Promise<unknown>) | null {
  switch (view.kind) {
    case 'inbox':
      return (noteId) =>
        fileNotesCommand(selectionFor(noteId), { courseId: null, sectionId: null });
    case 'pinned':
      return (noteId) => archiveOrPin(noteId, { pinned: true });
    case 'archived':
      return (noteId) => archiveNotesCommand(selectionFor(noteId), true);
    case 'trash':
      return (noteId) => trashNotesCommand(selectionFor(noteId));
    case 'tasks':
      // A note dropped here does not become a task — it opens the dialog with
      // the link already made, so the student still says what the task is.
      return async (noteId) =>
        useUiStore.getState().openTaskDialog({ noteIds: selectionFor(noteId) });
    default:
      return null;
  }
}

/** Pinning has no bulk command of its own — it is the one flag nothing else
 * needed in a batch — so the selection is walked here. */
async function archiveOrPin(noteId: string, patch: { pinned: boolean }): Promise<void> {
  for (const id of selectionFor(noteId)) {
    await updateNoteCommand({ noteId: id, ...patch });
  }
}

type MenuState = { point: ContextPoint; render: () => React.ReactNode } | null;

export function Sidebar() {
  const { t } = useTranslation();
  const courses = useLibraryStore((state) => state.courses);
  const sections = useLibraryStore((state) => state.sections);
  const tags = useLibraryStore((state) => state.tags);
  const savedSearches = useLibraryStore((state) => state.savedSearches);
  const templates = useLibraryStore((state) => state.templates);
  const tasks = useLibraryStore((state) => state.tasks);
  const taskCounts = countTasks(tasks);
  const refreshSections = useLibraryStore((state) => state.refreshSections);
  const view = useUiStore((state) => state.view);
  const setView = useUiStore((state) => state.setView);
  const selectNote = useUiStore((state) => state.selectNote);
  const note = useEditorStore((state) => state.note);
  const openNote = useEditorStore((state) => state.openNote);
  const { collapsed, toggle: toggleSection } = useCollapsedSections();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [courseDialog, setCourseDialog] = useState<Course | null | 'new'>(null);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [templateNameOpen, setTemplateNameOpen] = useState(false);
  const [sectionCourseId, setSectionCourseId] = useState<string | null>(null);
  const [editingSearch, setEditingSearch] = useState<SavedSearch | 'new' | null>(null);
  const [editingSection, setEditingSection] = useState<Section | null>(null);
  const [menu, setMenu] = useState<MenuState>(null);

  const closeMenu = useCallback(() => setMenu(null), []);

  async function confirmEmptyTrash() {
    const confirmed = await dialog.confirm(t('backups.emptyTrashConfirm'), {
      title: t('backups.emptyTrashTitle'),
      danger: true,
    });
    if (confirmed) await emptyTrashCommand();
  }

  const expand = useCallback(
    async (courseId: string) => {
      await refreshSections(courseId);
      setExpanded((current) => new Set(current).add(courseId));
    },
    [refreshSections],
  );

  async function toggleCourse(courseId: string) {
    if (expanded.has(courseId)) {
      setExpanded((current) => {
        const next = new Set(current);
        next.delete(courseId);
        return next;
      });
      return;
    }
    await expand(courseId);
  }

  async function openTemplate(templateId: string) {
    const template = templates.find((candidate) => candidate.id === templateId);
    if (!template) return;
    const result = await createNoteFromTemplateCommand(template);
    if (!result.ok) return;
    selectNote(result.value.id);
    await openNote(result.value.id);
  }

  async function newNoteIn(courseId: string, sectionId: string | null) {
    const result = await createNoteCommand({ courseId, sectionId });
    if (!result.ok) return;
    setView({ kind: 'course', courseId, ...(sectionId ? { sectionId } : {}) });
    selectNote(result.value.id);
    await openNote(result.value.id);
  }

  function openMenu(event: React.MouseEvent, render: () => React.ReactNode) {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ point: { x: event.clientX, y: event.clientY }, render });
  }

  return (
    <>
      <nav
        aria-label={t('sidebar.courses')}
        className="flex h-full w-full flex-col gap-4 overflow-y-auto border-r border-[var(--nb-divider)] bg-[var(--nb-sidebar-surface)] px-2 py-3"
      >
        <NowLine />
        <ul className="flex flex-col gap-0.5">
          {WORKING_VIEWS.map((smart) => (
            <SmartViewRow
              key={smart.labelKey}
              smart={smart}
              current={view}
              onSelect={() => setView(smart.view)}
              onContextMenu={(event) => event.preventDefault()}
            />
          ))}
          <SmartViewRow
            smart={TASKS_VIEW}
            current={view}
            badge={
              taskCounts.open > 0 ? (
                <span
                  className={cn(
                    'ml-auto shrink-0 rounded-full px-1.5 text-[11px] tabular-nums',
                    // Overdue is the only number worth colouring: a count of
                    // open tasks is a workload, a count of late ones is a
                    // problem.
                    taskCounts.overdue > 0
                      ? 'bg-[var(--nb-warn)] text-white'
                      : 'text-nb-text-3',
                  )}
                >
                  {taskCounts.overdue > 0 ? taskCounts.overdue : taskCounts.open}
                </span>
              ) : undefined
            }
            onSelect={() => setView({ kind: 'tasks' })}
            onContextMenu={(event) => event.preventDefault()}
          />

          {/* Archived and Trash are where notes go to stop being in the way,
              so they sit under a rule rather than in the same run as the
              views the student actually works in. */}
          <li aria-hidden className="my-1 h-px bg-[var(--nb-divider)]" />

          {ARCHIVE_VIEWS.map((smart) => (
            <SmartViewRow
              key={smart.labelKey}
              smart={smart}
              current={view}
              onSelect={() => setView(smart.view)}
              onContextMenu={(event) => {
                if (smart.view.kind !== 'trash') return;
                openMenu(event, () => (
                  <ContextMenu
                    point={{ x: event.clientX, y: event.clientY }}
                    onClose={closeMenu}
                    header={t('sidebar.trash')}
                    items={[
                      {
                        id: 'empty',
                        label: t('backups.emptyTrash'),
                        icon: Trash2,
                        danger: true,
                        onSelect: () => void confirmEmptyTrash(),
                      },
                    ]}
                  />
                ));
              }}
            />
          ))}
        </ul>

        <SidebarSection
          id="courses"
          count={courses.length}
          collapsed={collapsed.has('courses')}
          onToggle={toggleSection}
          title={t('sidebar.courses')}
          action={
            <GlassIconButton
              label={t('sidebar.newCourse')}
              className="size-6"
              onClick={() => setCourseDialog('new')}
            >
              <Plus size={13} />
            </GlassIconButton>
          }
        >
          {courses.length === 0 ? (
            <p className="px-2 text-[12px] text-nb-text-3">{t('sidebar.noCourses')}</p>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {courses.map((course) => (
                <CourseRow
                  key={course.id}
                  course={course}
                  courses={courses}
                  sections={sections[course.id] ?? []}
                  open={expanded.has(course.id)}
                  current={view}
                  onToggle={() => void toggleCourse(course.id)}
                  onSelect={(target) => setView(target)}
                  onNoteDropped={() => void expand(course.id)}
                  onEdit={() => setCourseDialog(course)}
                  onEditSection={setEditingSection}
                  onNewSection={() => setSectionCourseId(course.id)}
                  onNewNote={(sectionId) => void newNoteIn(course.id, sectionId)}
                  onContextMenu={openMenu}
                  closeMenu={closeMenu}
                />
              ))}
            </ul>
          )}
        </SidebarSection>

        <SidebarSection
          id="tags"
          count={tags.length}
          collapsed={collapsed.has('tags')}
          onToggle={toggleSection}
          title={t('sidebar.tags')}
          action={
            <GlassIconButton
              label={t('organization.tagManager')}
              className="size-6"
              onClick={() => setTagManagerOpen(true)}
            >
              <Settings2 size={12} />
            </GlassIconButton>
          }
        >
          <ul className="flex flex-col gap-0.5">
            {tags.map((tag) => (
              <TagRow
                key={tag.id}
                tag={tag}
                current={view}
                onSelect={() => setView({ kind: 'tag', tagId: tag.id })}
                onContextMenu={(event) =>
                  openMenu(event, () => (
                    <TagMenu
                      tag={tag}
                      point={{ x: event.clientX, y: event.clientY }}
                      onClose={closeMenu}
                      onManage={() => setTagManagerOpen(true)}
                    />
                  ))
                }
              />
            ))}
            {tags.length === 0 && (
              <li className="px-2 text-[12px] text-nb-text-3">{t('sidebar.noTags')}</li>
            )}
          </ul>
        </SidebarSection>

        <SidebarSection
          id="savedSearches"
          count={savedSearches.length}
          collapsed={collapsed.has('savedSearches')}
          onToggle={toggleSection}
          title={t('sidebar.savedSearches')}
          action={
            <GlassIconButton
              label={t('organization.newSavedSearch')}
              className="size-6"
              onClick={() => setEditingSearch('new')}
            >
              <Plus size={13} />
            </GlassIconButton>
          }
        >
          <ul className="flex flex-col gap-0.5">
            {savedSearches.map((search) => {
              const target: ViewKind = { kind: 'savedSearch', savedSearchId: search.id };
              return (
                <li key={search.id} className="group/search flex items-center">
                  <button
                    type="button"
                    className={cn(
                      rowClass,
                      'min-w-0 flex-1',
                      sameView(view, target)
                        ? 'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]'
                        : 'text-nb-text-2 hover:bg-[var(--nb-hover)]',
                    )}
                    onClick={() => setView(target)}
                    onContextMenu={(event) =>
                      openMenu(event, () => (
                        <ContextMenu
                          point={{ x: event.clientX, y: event.clientY }}
                          onClose={closeMenu}
                          header={search.name}
                          items={[
                            {
                              id: 'edit',
                              label: t('organization.editSavedSearch'),
                              icon: Settings2,
                              onSelect: () => setEditingSearch(search),
                            },
                            null,
                            {
                              id: 'delete',
                              label: t('common.delete'),
                              icon: Trash2,
                              danger: true,
                              onSelect: () => void deleteSavedSearchCommand(search.id),
                            },
                          ]}
                        />
                      ))
                    }
                  >
                    <Search size={12} className="shrink-0" />
                    <span className="truncate" title={search.name}>
                      {search.name}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={t('organization.editSavedSearch')}
                    className="hidden size-6 shrink-0 place-items-center text-nb-text-3 group-hover/search:grid"
                    onClick={() => setEditingSearch(search)}
                  >
                    <Settings2 size={11} />
                  </button>
                </li>
              );
            })}
            {savedSearches.length === 0 && (
              <li className="px-2 text-[12px] text-nb-text-3">
                {t('sidebar.noSavedSearches')}
              </li>
            )}
          </ul>
        </SidebarSection>

        <SidebarSection
          id="templates"
          count={templates.length}
          collapsed={collapsed.has('templates')}
          onToggle={toggleSection}
          title={t('organization.templates')}
          action={
            <GlassIconButton
              label={t('organization.saveAsTemplate')}
              className="size-6"
              disabled={!note}
              onClick={() => setTemplateNameOpen(true)}
            >
              <Plus size={13} />
            </GlassIconButton>
          }
        >
          <ul className="flex flex-col gap-0.5">
            {templates.map((template) => (
              <li key={template.id}>
                <button
                  type="button"
                  className={`${rowClass} min-w-0 text-nb-text-2 hover:bg-[var(--nb-hover)]`}
                  onClick={() => void openTemplate(template.id)}
                  onContextMenu={(event) =>
                    openMenu(event, () => (
                      <TemplateMenu
                        template={template}
                        point={{ x: event.clientX, y: event.clientY }}
                        onClose={closeMenu}
                        onUse={() => void openTemplate(template.id)}
                      />
                    ))
                  }
                >
                  <FileStack size={12} className="shrink-0" />
                  <span className="truncate" title={template.name}>
                    {template.name}
                  </span>
                </button>
              </li>
            ))}
            {templates.length === 0 && (
              <li className="px-2 text-[12px] text-nb-text-3">
                {t('organization.noTemplates')}
              </li>
            )}
          </ul>
        </SidebarSection>
      </nav>

      {menu?.render()}

      <CourseDialog
        open={courseDialog !== null}
        course={courseDialog === 'new' ? null : courseDialog}
        onClose={() => setCourseDialog(null)}
      />
      <TagManagerDialog open={tagManagerOpen} onClose={() => setTagManagerOpen(false)} />
      <NameDialog
        open={templateNameOpen}
        label={t('organization.saveAsTemplate')}
        initialValue={note?.title ?? ''}
        onClose={() => setTemplateNameOpen(false)}
        onSubmit={async (name) => {
          if (!note) return;
          const result = await saveNoteAsTemplateCommand(note, name, false);
          if (result.ok) setTemplateNameOpen(false);
        }}
      />
      <SavedSearchDialog search={editingSearch} onClose={() => setEditingSearch(null)} />
      <NameDialog
        open={editingSection !== null}
        label={t('organization.editSection')}
        initialValue={editingSection?.name}
        onClose={() => setEditingSection(null)}
        onSubmit={async (name) => {
          if (!editingSection) return;
          const result = await updateSectionCommand({ ...editingSection, name });
          if (result.ok) setEditingSection(null);
        }}
      />
      <NameDialog
        open={sectionCourseId !== null}
        label={t('organization.newSection')}
        onClose={() => setSectionCourseId(null)}
        onSubmit={async (name) => {
          if (!sectionCourseId) return;
          const result = await createSectionCommand({ courseId: sectionCourseId, name });
          if (result.ok) {
            setSectionCourseId(null);
            await expand(result.value.courseId);
          }
        }}
      />
    </>
  );
}

// -- Rows --------------------------------------------------------------------

function SmartViewRow({
  smart,
  current,
  badge,
  onSelect,
  onContextMenu,
}: {
  smart: SmartView;
  current: ViewKind;
  /** A trailing count. Only Tasks has one; the rest pass nothing. */
  badge?: React.ReactNode;
  onSelect(): void;
  onContextMenu(event: React.MouseEvent): void;
}) {
  const { t } = useTranslation();
  const action = smartViewDrop(smart.view);
  const drop = useDropTarget({
    accepts: ['note'],
    disabled: action === null,
    onDrop: (_kind, noteId) => void action?.(noteId),
  });
  const selected = sameView(current, smart.view);
  const Icon = smart.icon;
  const destructive = smart.view.kind === 'trash';

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        onContextMenu={onContextMenu}
        aria-current={selected ? 'page' : undefined}
        {...drop.handlers}
        className={cn(
          rowClass,
          drop.active
            ? destructive
              ? 'bg-[var(--nb-active)] text-[var(--nb-danger)] ring-1 ring-inset ring-[var(--nb-danger)]'
              : dropClass
            : selected
              ? 'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]'
              : 'text-nb-text-2 hover:bg-[var(--nb-hover)]',
        )}
      >
        <Icon size={14} className="shrink-0" />
        <span className="truncate">{t(smart.labelKey)}</span>
        {badge}
      </button>
    </li>
  );
}

function TagRow({
  tag,
  current,
  onSelect,
  onContextMenu,
}: {
  tag: Tag;
  current: ViewKind;
  onSelect(): void;
  onContextMenu(event: React.MouseEvent): void;
}) {
  const { t } = useTranslation();
  const target: ViewKind = { kind: 'tag', tagId: tag.id };
  const label = tagLabel(tag, t);
  // Dropping adds the tag and never moves the note: a tag is a label, not a
  // place, so the note keeps its course and every other tag it had.
  const drop = useDropTarget({
    accepts: ['note'],
    onDrop: (_kind, noteId) => void tagNotesCommand(selectionFor(noteId), tag.id, 'add'),
  });

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        onContextMenu={onContextMenu}
        aria-current={sameView(current, target) ? 'page' : undefined}
        {...drop.handlers}
        className={cn(
          rowClass,
          drop.active
            ? dropClass
            : sameView(current, target)
              ? 'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]'
              : 'text-nb-text-2 hover:bg-[var(--nb-hover)]',
        )}
      >
        <span
          aria-hidden
          className="size-2.5 shrink-0 rounded-full border border-black/10"
          style={{ backgroundColor: tag.color }}
        />
        <span className="truncate" title={label.full}>
          {label.facet && (
            <span className="mr-1 text-[10.5px] uppercase tracking-wide text-nb-text-3">
              {label.facet}
            </span>
          )}
          {label.name}
        </span>
      </button>
    </li>
  );
}

function CourseRow({
  course,
  courses,
  sections,
  open,
  current,
  onToggle,
  onSelect,
  onNoteDropped,
  onEdit,
  onEditSection,
  onNewSection,
  onNewNote,
  onContextMenu,
  closeMenu,
}: {
  course: Course;
  courses: Course[];
  sections: Section[];
  open: boolean;
  current: ViewKind;
  onToggle(): void;
  onSelect(view: ViewKind): void;
  onNoteDropped(): void;
  onEdit(): void;
  onEditSection(section: Section): void;
  onNewSection(): void;
  onNewNote(sectionId: string | null): void;
  onContextMenu(event: React.MouseEvent, render: () => React.ReactNode): void;
  closeMenu(): void;
}) {
  const { t } = useTranslation();
  const courseView: ViewKind = { kind: 'course', courseId: course.id };
  const selected = sameView(current, courseView);

  const drop = useDropTarget({
    accepts: ['note', 'course'],
    onDrop: (kind, id) => {
      if (kind === 'course') {
        if (id === course.id) return;
        void reorderCoursesCommand(reordered(courses, id, course.id));
        return;
      }
      void fileNotesCommand(selectionFor(id), {
        courseId: course.id,
        sectionId: null,
      });
      onNoteDropped();
    },
  });

  return (
    <li {...drop.handlers}>
      <div className="group/course relative flex items-center">
        <button
          type="button"
          className="grid size-6 shrink-0 place-items-center rounded-nb-xs text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:text-nb-text-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]"
          aria-label={open ? t('organization.collapse') : t('organization.expand')}
          aria-expanded={open}
          onClick={onToggle}
        >
          <ChevronRight
            size={13}
            aria-hidden
            className={cn(
              'transition-transform duration-[var(--nb-t-base)] ease-[var(--nb-ease-out)] motion-reduce:transition-none',
              open && 'rotate-90',
            )}
          />
        </button>
        <button
          type="button"
          draggable
          onDragStart={(event) => startDrag(event, 'course', course.id, course.name)}
          onDragEnd={endDrag}
          onClick={() => onSelect(courseView)}
          onDoubleClick={onEdit}
          aria-current={selected ? 'page' : undefined}
          onContextMenu={(event) =>
            onContextMenu(event, () => (
              <ContextMenu
                point={{ x: event.clientX, y: event.clientY }}
                onClose={closeMenu}
                header={`${course.icon} ${course.name}`}
                items={[
                  {
                    id: 'note',
                    label: t('noteList.newNote'),
                    icon: FilePlus2,
                    onSelect: () => onNewNote(null),
                  },
                  {
                    id: 'section',
                    label: t('organization.newSection'),
                    icon: FolderPlus,
                    onSelect: onNewSection,
                  },
                  {
                    id: 'tasks',
                    label: t('sidebar.tasks'),
                    icon: ListTodo,
                    onSelect: () =>
                      useUiStore.getState().openTasksView({ courseId: course.id }),
                  },
                  {
                    id: 'vocabulary',
                    label: t('menu.courseVocabulary'),
                    icon: BookText,
                    onSelect: () => useUiStore.getState().openVocabulary(course.id),
                  },
                  // Only for a course with a timetable: an entry that can only
                  // answer "nothing to export" is noise in a menu.
                  ...(course.meetings.length
                    ? [
                        {
                          id: 'timetable',
                          label: t('menu.exportTimetable'),
                          icon: CalendarClock,
                          onSelect: () => void exportTimetable(course.id),
                        },
                      ]
                    : []),
                  null,
                  {
                    id: 'edit',
                    label: t('organization.editCourse'),
                    icon: Pencil,
                    onSelect: onEdit,
                  },
                  null,
                  {
                    id: 'delete',
                    label: t('organization.deleteCourse'),
                    icon: Trash2,
                    danger: true,
                    onSelect: () => {
                      if (window.confirm(t('organization.deleteCourseConfirm'))) {
                        void deleteCourseCommand(course.id);
                      }
                    },
                  },
                ]}
              />
            ))
          }
          className={cn(
            rowClass,
            // Makes room for the hover action, so the name ellipsises short
            // of it instead of running underneath.
            'min-w-0 flex-1 pl-1 group-focus-within/course:pr-8 group-hover/course:pr-8',
            drop.active
              ? dropClass
              : selected
                ? 'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]'
                : 'text-nb-text-2 hover:bg-[var(--nb-hover)]',
          )}
        >
          {/* The course's colour tints its icon's tile, as a coloured folder
              does in Finder, instead of a dot at the far end of the row that
              took the room the name needed. */}
          <span
            aria-hidden
            className="grid size-[18px] shrink-0 place-items-center rounded-[5px] text-[11px] leading-none"
            style={{ background: `color-mix(in srgb, ${course.color} 22%, transparent)` }}
          >
            {course.icon}
          </span>
          <span className="truncate" title={course.name}>
            {course.name}
          </span>
        </button>
        {/* On hover rather than as a row under every open course: four
            courses open meant four identical "New section" lines. */}
        <button
          type="button"
          aria-label={t('organization.newSection')}
          title={t('organization.newSection')}
          onClick={onNewSection}
          className="absolute right-0.5 top-0.5 grid size-6 place-items-center rounded-nb-xs text-nb-text-3 opacity-0 transition-[opacity,background-color,color] duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)] group-hover/course:opacity-100"
        >
          <FolderPlus size={12} aria-hidden />
        </button>
      </div>

      {open && sections.length > 0 && (
        <ul className="nb-sidebar-reveal ml-[22px] mt-0.5 border-l border-[var(--nb-divider)] pl-1.5">
          {sections.map((section) => (
            <SectionRow
              key={section.id}
              section={section}
              sections={sections}
              current={current}
              onSelect={onSelect}
              onRename={() => onEditSection(section)}
              onNewNote={() => onNewNote(section.id)}
              onContextMenu={onContextMenu}
              closeMenu={closeMenu}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function SectionRow({
  section,
  sections,
  current,
  onSelect,
  onRename,
  onNewNote,
  onContextMenu,
  closeMenu,
}: {
  section: Section;
  sections: Section[];
  current: ViewKind;
  onSelect(view: ViewKind): void;
  onRename(): void;
  onNewNote(): void;
  onContextMenu(event: React.MouseEvent, render: () => React.ReactNode): void;
  closeMenu(): void;
}) {
  const { t } = useTranslation();
  const target: ViewKind = {
    kind: 'course',
    courseId: section.courseId,
    sectionId: section.id,
  };
  const selected = sameView(current, target);

  const drop = useDropTarget({
    accepts: ['note', 'section'],
    onDrop: (kind, id) => {
      if (kind === 'section') {
        if (id === section.id) return;
        void reorderSectionsCommand(
          section.courseId,
          reordered(sections, id, section.id),
        );
        return;
      }
      void fileNotesCommand(selectionFor(id), {
        courseId: section.courseId,
        sectionId: section.id,
      });
    },
  });

  return (
    <li className="group/section flex items-center" {...drop.handlers}>
      <button
        type="button"
        draggable
        onDragStart={(event) => startDrag(event, 'section', section.id, section.name)}
        onDragEnd={endDrag}
        className={cn(
          rowClass,
          'min-w-0 flex-1 text-[12px]',
          drop.active
            ? dropClass
            : selected
              ? 'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]'
              : 'text-nb-text-2 hover:bg-[var(--nb-hover)]',
        )}
        onClick={() => onSelect(target)}
        onDoubleClick={onRename}
        onContextMenu={(event) =>
          onContextMenu(event, () => (
            <ContextMenu
              point={{ x: event.clientX, y: event.clientY }}
              onClose={closeMenu}
              header={section.name}
              items={[
                {
                  id: 'note',
                  label: t('noteList.newNote'),
                  icon: FilePlus2,
                  onSelect: onNewNote,
                },
                {
                  id: 'rename',
                  label: t('organization.editSection'),
                  icon: Pencil,
                  onSelect: onRename,
                },
                null,
                {
                  id: 'delete',
                  label: t('organization.deleteSection'),
                  icon: Trash2,
                  danger: true,
                  onSelect: () => {
                    if (window.confirm(t('organization.deleteSectionConfirm'))) {
                      void deleteSectionCommand(section);
                    }
                  },
                },
              ]}
            />
          ))
        }
      >
        <span className="truncate" title={section.name}>
          {section.name}
        </span>
      </button>
      <button
        type="button"
        aria-label={t('organization.deleteSection')}
        className="hidden size-6 shrink-0 place-items-center text-nb-text-3 group-hover/section:grid"
        onClick={() => {
          if (window.confirm(t('organization.deleteSectionConfirm'))) {
            void deleteSectionCommand(section);
          }
        }}
      >
        <X size={11} />
      </button>
    </li>
  );
}

function TagMenu({
  tag,
  point,
  onClose,
  onManage,
}: {
  tag: Tag;
  point: ContextPoint;
  onClose(): void;
  onManage(): void;
}) {
  const { t } = useTranslation();
  return (
    <ContextMenu
      point={point}
      onClose={onClose}
      header={tagLabel(tag, t).full}
      items={[
        {
          id: 'manage',
          label: t('organization.tagManager'),
          icon: Settings2,
          onSelect: onManage,
        },
        null,
        {
          id: 'delete',
          label: t('common.delete'),
          icon: Trash2,
          danger: true,
          onSelect: () => {
            if (window.confirm(t('organization.deleteTagConfirm'))) {
              void deleteTagCommand(tag.id);
            }
          },
        },
      ]}
    />
  );
}

function TemplateMenu({
  template,
  point,
  onClose,
  onUse,
}: {
  template: NoteTemplate;
  point: ContextPoint;
  onClose(): void;
  onUse(): void;
}) {
  const { t } = useTranslation();
  return (
    <ContextMenu
      point={point}
      onClose={onClose}
      header={template.name}
      items={[
        {
          id: 'use',
          label: t('organization.newFromTemplate'),
          icon: FilePlus2,
          onSelect: onUse,
        },
        null,
        {
          id: 'delete',
          label: t('common.delete'),
          icon: Trash2,
          danger: true,
          onSelect: () => void deleteTemplateCommand(template.id),
        },
      ]}
    />
  );
}

type SectionId = 'courses' | 'tags' | 'savedSearches' | 'templates';

/** Collapsed sections are a view preference of this Mac, not library data,
 * so they live in `localStorage` — and a profile that refuses storage just
 * starts with every section open. */
const COLLAPSED_KEY = 'notabene.sidebar.collapsed';

function readCollapsed(): Set<SectionId> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(value) ? (value as SectionId[]) : []);
  } catch {
    return new Set();
  }
}

function useCollapsedSections() {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggle = useCallback((id: SectionId) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {
        // Storage refused: the choice lasts for this session.
      }
      return next;
    });
  }, []);
  return { collapsed, toggle };
}

function SidebarSection({
  id,
  title,
  count,
  collapsed,
  onToggle,
  action,
  children,
}: {
  id: SectionId;
  title: string;
  /** Shown while collapsed, so a folded section still says what it holds. */
  count: number;
  collapsed: boolean;
  onToggle(id: SectionId): void;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const bodyId = `nb-sidebar-${id}`;
  return (
    <section>
      <div className="group/section mb-1 flex min-h-6 items-center justify-between gap-1 pl-1 pr-2">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          onClick={() => onToggle(id)}
          className="flex min-w-0 items-center gap-1 rounded-nb-sm px-1 py-0.5 text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:text-nb-text-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]"
        >
          <ChevronRight
            size={11}
            aria-hidden
            className={cn(
              'shrink-0 transition-transform duration-[var(--nb-t-base)] ease-[var(--nb-ease-out)]',
              !collapsed && 'rotate-90',
            )}
          />
          <h2 className="min-w-0 truncate text-[11.5px] font-semibold">{title}</h2>
          {collapsed && count > 0 && (
            <span className="ml-1 rounded-full bg-[var(--nb-hover)] px-1.5 text-[10.5px] font-medium tabular-nums text-nb-text-3">
              {count}
            </span>
          )}
        </button>
        {action}
      </div>
      {/* Folded with a grid row rather than unmounted, so it can animate
          and so a drop target inside keeps its state. */}
      <div
        id={bodyId}
        className={cn(
          'grid transition-[grid-template-rows,opacity] duration-[var(--nb-t-base)] ease-[var(--nb-ease-out)] motion-reduce:transition-none',
          collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100',
        )}
        inert={collapsed}
      >
        <div className="min-h-0 overflow-hidden">{children}</div>
      </div>
    </section>
  );
}

/** Move `movedId` to where `targetId` currently sits. */
function reordered<T extends { id: string }>(
  items: T[],
  movedId: string,
  targetId: string,
): string[] {
  const ids = items.map((item) => item.id);
  const from = ids.indexOf(movedId);
  const to = ids.indexOf(targetId);
  if (from === -1 || to === -1) return ids;
  ids.splice(to, 0, ids.splice(from, 1)[0]!);
  return ids;
}
