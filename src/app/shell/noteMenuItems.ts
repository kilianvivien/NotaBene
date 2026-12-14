import { Inbox } from 'lucide-react';
import type { ContextMenuEntry } from '@/components/glass';
import { fileNotesCommand } from '@/lib/commands';
import type { Course } from '@/lib/schema';

/** The selection bar and the row menu file notes into the same destinations.
 * An explicit course drop targets its root, including within the same course. */
export function moveItems(
  ids: string[],
  courses: Course[],
  inbox: string,
): ContextMenuEntry[] {
  const move = (courseId: string | null) => () =>
    void fileNotesCommand(ids, { courseId, sectionId: null });
  return [
    { id: 'inbox', label: inbox, icon: Inbox, onSelect: move(null) },
    null,
    ...courses
      .filter((course) => !course.archived)
      .map((course) => ({
        id: `course-${course.id}`,
        label: course.name,
        swatch: course.color,
        onSelect: move(course.id),
      })),
  ];
}
