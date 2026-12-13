import { useCallback, useState } from 'react';
import {
  Archive,
  Files,
  FileStack,
  Inbox,
  ListTodo,
  Pin,
  Plus,
  Search,
  Settings2,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ContextMenu, GlassIconButton, type ContextPoint } from '@/components/glass';
import { dialog } from '@/lib/adapters';
import {
  createNoteCommand,
  createNoteFromTemplateCommand,
  createSectionCommand,
  deleteSavedSearchCommand,
  emptyTrashCommand,
  saveNoteAsTemplateCommand,
  updateSectionCommand,
} from '@/lib/commands';
import { taskCounts as countTasks } from '@/app/tasks/taskGrouping';
import type { Course, SavedSearch, Section } from '@/lib/schema';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useUiStore, type ViewKind } from '@/lib/state/uiStore';
import { cn } from '@/lib/utils/cn';
import {
  CourseDialog,
  NameDialog,
  SavedSearchDialog,
  TagManagerDialog,
} from '@/app/organization/OrganizationModals';
import { NowLine } from './NowLine';
import { rowClass, sameView, type SmartView } from './sidebarDrop';
import { CourseRow, SmartViewRow, TagMenu, TagRow, TemplateMenu } from './SidebarRows';
import { SidebarSection } from './SidebarSection';
import { useCollapsedSections } from './sidebarState';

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
  const noteTitle = useEditorStore((state) => state.note?.title);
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
              disabled={noteTitle === undefined}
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
        initialValue={noteTitle ?? ''}
        onClose={() => setTemplateNameOpen(false)}
        onSubmit={async (name) => {
          const note = useEditorStore.getState().note;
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
