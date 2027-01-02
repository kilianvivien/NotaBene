/**
 * The sidebar rows: smart views, tags, courses and their sections, the tag
 * and template menus, and what a note dropped on a row does. Split from
 * `Sidebar` (plan §6 item 6), which keeps the layout.
 */
import {
  BookText,
  CalendarClock,
  ChevronRight,
  FilePlus2,
  FolderPlus,
  ListTodo,
  Pencil,
  Settings2,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ContextMenu, type ContextPoint } from '@/components/glass';
import {
  deleteCourseCommand,
  deleteSectionCommand,
  deleteTagCommand,
  deleteTemplateCommand,
  exportTimetable,
  fileNotesCommand,
  reorderCoursesCommand,
  reorderSectionsCommand,
  tagNotesCommand,
} from '@/lib/commands';
import { tagLabel } from '@/lib/notes/tagLabel';
import type { Course, NoteTemplate, Section, Tag } from '@/lib/schema';
import { selectionFor, useUiStore, type ViewKind } from '@/lib/state/uiStore';
import { cn } from '@/lib/utils/cn';
import { reordered } from './sidebarState';
import { endDrag, startDrag, useDropTarget } from './dnd';
import {
  dropClass,
  rowClass,
  rowIdleClass,
  rowSelectedClass,
  sameView,
  smartViewDrop,
  type SmartView,
} from './sidebarDrop';

export function SmartViewRow({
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
              ? rowSelectedClass
              : rowIdleClass,
        )}
      >
        <Icon size={16} strokeWidth={1.75} className="shrink-0 text-[var(--nb-accent)]" />
        <span className="truncate">{t(smart.labelKey)}</span>
        {badge}
      </button>
    </li>
  );
}

export function TagRow({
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
        data-sidebar-row={tag.id}
        onClick={onSelect}
        onContextMenu={onContextMenu}
        aria-current={sameView(current, target) ? 'page' : undefined}
        {...drop.handlers}
        className={cn(
          rowClass,
          drop.active
            ? dropClass
            : sameView(current, target)
              ? rowSelectedClass
              : rowIdleClass,
        )}
      >
        <span
          aria-hidden
          className="ml-[3px] mr-[3px] size-2.5 shrink-0 rounded-full shadow-[inset_0_0_0_0.5px_rgb(0_0_0/18%)]"
          style={{ backgroundColor: tag.color }}
        />
        <span className="truncate" title={label.full}>
          {label.facet && (
            <span className="mr-1 text-[10.5px] text-nb-text-3">{label.facet}</span>
          )}
          {label.name}
        </span>
      </button>
    </li>
  );
}

export function CourseRow({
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
          className="absolute left-0 top-[3px] z-10 grid size-6 shrink-0 place-items-center rounded-full text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:text-nb-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]"
          aria-label={open ? t('organization.collapse') : t('organization.expand')}
          aria-expanded={open}
          onClick={onToggle}
        >
          <ChevronRight
            size={12}
            strokeWidth={2}
            aria-hidden
            className={cn(
              'transition-transform duration-[var(--nb-t-base)] ease-[var(--nb-ease-out)] motion-reduce:transition-none',
              open && 'rotate-90',
            )}
          />
        </button>
        <button
          type="button"
          data-sidebar-row={course.id}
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
            'min-w-0 flex-1 pl-[26px] group-focus-within/course:pr-8 group-hover/course:pr-8',
            drop.active ? dropClass : selected ? rowSelectedClass : rowIdleClass,
          )}
        >
          {/* The course's colour tints its icon's tile, as a coloured folder
              does in Finder, instead of a dot at the far end of the row that
              took the room the name needed. */}
          <span
            aria-hidden
            className="grid size-5 shrink-0 place-items-center rounded-[6px] text-[12px] leading-none"
            style={{
              background: `color-mix(in srgb, ${course.color} 20%, transparent)`,
              boxShadow: `inset 0 0 0 0.5px color-mix(in srgb, ${course.color} 35%, transparent)`,
            }}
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
          className="absolute right-1 top-[3px] grid size-6 place-items-center rounded-full text-nb-text-3 opacity-0 transition-[opacity,background-color,color] duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)] group-hover/course:opacity-100"
        >
          <FolderPlus size={12} aria-hidden />
        </button>
      </div>

      {open && sections.length > 0 && (
        <ul className="nb-sidebar-reveal mt-px flex flex-col gap-px">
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
        data-sidebar-row={section.id}
        draggable
        onDragStart={(event) => startDrag(event, 'section', section.id, section.name)}
        onDragEnd={endDrag}
        className={cn(
          rowClass,
          'min-w-0 flex-1 pl-[55px]',
          drop.active ? dropClass : selected ? rowSelectedClass : rowIdleClass,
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
    </li>
  );
}

export function TagMenu({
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

export function TemplateMenu({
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
