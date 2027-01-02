import { useCallback, useState } from 'react';
import {
  Archive,
  Files,
  FileStack,
  FolderPlus,
  FolderSearch,
  GraduationCap,
  Inbox,
  ListTodo,
  Pin,
  Plus,
  Search,
  Settings,
  Settings2,
  Tags,
  Trash2,
  Waypoints,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  ContextMenu,
  GlassIconButton,
  useRowFocus,
  useScrollEdges,
  type ContextPoint,
} from '@/components/glass';
import { dialog } from '@/lib/adapters';
import {
  createNoteCommand,
  createNoteFromTemplateCommand,
  createSectionCommand,
  deleteSavedSearchCommand,
  emptyTrashCommand,
  runAppCommand,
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
import {
  rowClass,
  rowIdleClass,
  rowStateClass,
  sameView,
  type SmartView,
} from './sidebarDrop';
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

/** Put away rather than in play, so they sit in the Library group at the
 * foot rather than in the run of views the student works in. */
const ARCHIVE_VIEWS: SmartView[] = [
  { view: { kind: 'archived' }, icon: Archive, labelKey: 'sidebar.archived' },
  { view: { kind: 'trash' }, icon: Trash2, labelKey: 'sidebar.trash' },
];

/** A section heading's own action: small, round, and only drawn while the
 * heading is hovered or holds focus (`SidebarSection`). */
function HeadingAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <GlassIconButton
      label={label}
      disabled={disabled}
      className="size-5 text-nb-text-3 hover:text-nb-text"
      onClick={onClick}
    >
      {children}
    </GlassIconButton>
  );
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
  const graphOpen = useUiStore((state) => state.graphOpen);
  const currentCourseId = view.kind === 'course' ? view.courseId : null;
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
  const edges = useScrollEdges<HTMLElement>();
  const rowFocus = useRowFocus(edges.ref, 'data-sidebar-row');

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

  const libraryActive = graphOpen;

  function openAddMenu(event: React.MouseEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const point = { x: box.left, y: box.top - 4 };
    setMenu({
      point,
      render: () => (
        <ContextMenu
          point={point}
          onClose={closeMenu}
          items={[
            {
              id: 'course',
              label: t('sidebar.newCourse'),
              icon: GraduationCap,
              onSelect: () => setCourseDialog('new'),
            },
            {
              id: 'section',
              label: t('organization.newSection'),
              icon: FolderPlus,
              disabled: currentCourseId === null,
              onSelect: () => currentCourseId && setSectionCourseId(currentCourseId),
            },
            null,
            {
              id: 'smartFolder',
              label: t('organization.newSavedSearch'),
              icon: Search,
              onSelect: () => setEditingSearch('new'),
            },
            {
              id: 'template',
              label: t('organization.saveAsTemplate'),
              icon: FileStack,
              disabled: noteTitle === undefined,
              onSelect: () => setTemplateNameOpen(true),
            },
            {
              id: 'tags',
              label: t('organization.tagManager'),
              icon: Tags,
              onSelect: () => setTagManagerOpen(true),
            },
          ]}
        />
      ),
    });
  }

  return (
    <>
      <nav
        aria-label={t('sidebar.courses')}
        {...edges}
        {...rowFocus}
        className="nb-edge-mask flex min-h-0 w-full flex-1 flex-col gap-1 overflow-y-auto px-2 pb-3"
      >
        <NowLine />
        <ul className="flex flex-col gap-px">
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
                    'ml-auto shrink-0 text-[11.5px] font-normal tabular-nums',
                    // Overdue is the only number worth colouring: a count of
                    // open tasks is a workload, a count of late ones is a
                    // problem.
                    taskCounts.overdue > 0
                      ? 'rounded-full bg-[var(--nb-warn)] px-1.5 font-medium text-white'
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
        </ul>

        <SidebarSection
          id="courses"
          count={courses.length}
          collapsed={collapsed.has('courses')}
          onToggle={toggleSection}
          title={t('sidebar.courses')}
          action={
            <HeadingAction
              label={t('sidebar.newCourse')}
              onClick={() => setCourseDialog('new')}
            >
              <Plus size={13} />
            </HeadingAction>
          }
        >
          {courses.length === 0 ? (
            <button
              type="button"
              className={cn(rowClass, rowIdleClass, 'text-nb-text-3')}
              onClick={() => setCourseDialog('new')}
            >
              <Plus size={16} strokeWidth={1.75} className="shrink-0" />
              <span className="truncate">{t('sidebar.noCourses')}</span>
            </button>
          ) : (
            <ul className="flex flex-col gap-px">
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

        {/* Tags, smart folders and templates appear once they hold something:
            three headings over three "nothing yet" lines was most of a new
            student's sidebar. Each is still created from the + at the foot. */}
        {tags.length > 0 && (
          <SidebarSection
            id="tags"
            count={tags.length}
            collapsed={collapsed.has('tags')}
            onToggle={toggleSection}
            title={t('sidebar.tags')}
            action={
              <HeadingAction
                label={t('organization.tagManager')}
                onClick={() => setTagManagerOpen(true)}
              >
                <Settings2 size={12} />
              </HeadingAction>
            }
          >
            <ul className="flex flex-col gap-px">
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
            </ul>
          </SidebarSection>
        )}

        {savedSearches.length > 0 && (
          <SidebarSection
            id="savedSearches"
            count={savedSearches.length}
            collapsed={collapsed.has('savedSearches')}
            onToggle={toggleSection}
            title={t('sidebar.savedSearches')}
            action={
              <HeadingAction
                label={t('organization.newSavedSearch')}
                onClick={() => setEditingSearch('new')}
              >
                <Plus size={13} />
              </HeadingAction>
            }
          >
            <ul className="flex flex-col gap-px">
              {savedSearches.map((search) => {
                const target: ViewKind = {
                  kind: 'savedSearch',
                  savedSearchId: search.id,
                };
                return (
                  <li key={search.id}>
                    <button
                      type="button"
                      data-sidebar-row={search.id}
                      aria-current={sameView(view, target) ? 'page' : undefined}
                      className={cn(rowClass, rowStateClass(sameView(view, target)))}
                      onClick={() => setView(target)}
                      onDoubleClick={() => setEditingSearch(search)}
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
                      <FolderSearch
                        size={16}
                        strokeWidth={1.75}
                        className="shrink-0 text-[var(--nb-accent)]"
                      />
                      <span className="truncate" title={search.name}>
                        {search.name}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </SidebarSection>
        )}

        {templates.length > 0 && (
          <SidebarSection
            id="templates"
            count={templates.length}
            collapsed={collapsed.has('templates')}
            onToggle={toggleSection}
            title={t('organization.templates')}
            action={
              <HeadingAction
                label={t('organization.saveAsTemplate')}
                disabled={noteTitle === undefined}
                onClick={() => setTemplateNameOpen(true)}
              >
                <Plus size={13} />
              </HeadingAction>
            }
          >
            <ul className="flex flex-col gap-px">
              {templates.map((template) => (
                <li key={template.id}>
                  <button
                    type="button"
                    data-sidebar-row={template.id}
                    className={cn(rowClass, rowIdleClass)}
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
                    <FileStack
                      size={16}
                      strokeWidth={1.75}
                      className="shrink-0 text-[var(--nb-accent)]"
                    />
                    <span className="truncate" title={template.name}>
                      {template.name}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </SidebarSection>
        )}

        {/* Where things go to stop being in the way, and the one view of the
            whole library: the mock-ups' *Bibliothèque*. */}
        <SidebarSection
          id="library"
          count={0}
          collapsed={collapsed.has('library')}
          onToggle={toggleSection}
          title={t('sidebar.library')}
        >
          <ul className="flex flex-col gap-px">
            <li>
              <button
                type="button"
                aria-pressed={libraryActive}
                className={cn(rowClass, rowStateClass(libraryActive))}
                onClick={() => void runAppCommand('view.graph')}
              >
                <Waypoints
                  size={16}
                  strokeWidth={1.75}
                  className="shrink-0 text-[var(--nb-accent)]"
                />
                <span className="truncate">{t('menu.graph')}</span>
              </button>
            </li>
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
        </SidebarSection>
      </nav>

      {/* The foot of the sidebar, as the B mock-ups have it: add on the
          leading side, Settings on the trailing one. Settings goes through
          the command router like every other chrome control. */}
      <div className="flex shrink-0 items-center justify-between px-2 pb-2 pt-1">
        <GlassIconButton
          label={t('sidebar.add')}
          aria-haspopup="menu"
          className="size-7 text-nb-text-2 hover:text-nb-text"
          onClick={openAddMenu}
        >
          <Plus size={16} aria-hidden />
        </GlassIconButton>
        <GlassIconButton
          label={t('settings.title')}
          className="size-7 text-nb-text-2 hover:text-nb-text"
          onClick={() => void runAppCommand('app.settings')}
        >
          <Settings size={15} aria-hidden />
        </GlassIconButton>
      </div>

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
