/** The web demo's sample library, written once per language. */
export type DemoCourseId = 'physics' | 'economics' | 'history';

export interface DemoNote {
  /** Fixed, so notes can name each other: `[[Title|demo-…]]`. */
  id: string;
  course: DemoCourseId | null;
  section?: string;
  title: string;
  /** How long ago it was last edited. */
  daysAgo: number;
  tags?: { namespace: 'topic' | 'exam'; name: string }[];
  pinned?: boolean;
  /** NotaBene's own Markdown dialect. */
  markdown: string;
  /** Drawn at the foot of the note: a root and its branches. */
  map?: { title: string; root: string; branches: string[] };
}

export interface DemoTask {
  title: string;
  course: DemoCourseId;
  /** Days from today; negative is overdue. */
  dueIn: number;
  priority?: 'low' | 'medium' | 'high';
  weekly?: boolean;
  done?: boolean;
  notes?: string[];
}

export interface DemoLibrary {
  courses: Record<DemoCourseId, { name: string; icon: string; color: string }>;
  notes: DemoNote[];
  tasks: DemoTask[];
}
