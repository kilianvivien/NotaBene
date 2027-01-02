import type { Extensions } from '@tiptap/core';
import type { Abbreviation as AbbreviationRule } from '@/lib/adapters';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Typography from '@tiptap/extension-typography';
import Link from '@tiptap/extension-link';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Table, TableRow } from '@tiptap/extension-table';
import { Callout } from './Callout';
import { Toggle } from './Toggle';
import { MathBlock, MathInline } from './Math';
import { WikiLink } from './WikiLink';
import { TaskRef } from './TaskRef';
import { Drawing } from './Drawing';
import { MindMap } from './MindMap';
import { AssetImage } from './AssetImage';
import { ImageDrawingJobs } from './ImageDrawingJobs';
import { forgetImageDrawingCommand } from '@/lib/commands/imageDrawingCommands';
import { AlignedTableCell, AlignedTableHeader } from './AlignedTable';
import { Abbreviation } from './Abbreviation';
import { Concentration, type ConcentrationState } from './Concentration';
import { WordCompletion, type WordCompletionOptions } from './WordCompletion';
import { Footnote } from './Footnote';
import { LongForm } from './LongForm';
import { TranscriptEdits, type TranscriptEditsOptions } from './TranscriptEdits';
import { LectureAnchors, type LectureAnchorsOptions } from './LectureAnchors';

const CONCENTRATION_OFF: ConcentrationState = {
  active: false,
  lineFocus: 'off',
  blockCaret: false,
  typewriterScrolling: false,
};

const COMPLETION_OFF: WordCompletionOptions = {
  resolve: () => null,
  settings: () => ({
    enabled: false,
    minPrefix: 3,
    presence: 'balanced',
    fromCurrentNote: false,
    learn: false,
    hint: 'never',
  }),
  triggers: () => [],
};

/**
 * `resolveAbbreviations`, `resolveConcentration` and `completion` are getters,
 * not values: the extensions array is memoised for the life of an editor, and
 * all three change while a note is open — in Settings, or, for the
 * vocabulary, when a rebuild lands.
 */
export function editorExtensions(
  placeholder: string,
  resolveAbbreviations: () => readonly AbbreviationRule[] = () => [],
  resolveConcentration: () => ConcentrationState = () => CONCENTRATION_OFF,
  completion: WordCompletionOptions = COMPLETION_OFF,
  // Always registered, even with nothing recording: an editor without the
  // attribute in its schema would drop every anchor on the next save.
  lectureAnchors: Partial<LectureAnchorsOptions> = {},
  sharedHistory = false,
  transcriptEdits: TranscriptEditsOptions = {},
): Extensions {
  return [
    StarterKit.configure({
      // Standalone editors keep local history. The note pane uses the
      // revision-checked command for both typing and external writes.
      ...(sharedHistory ? { undoRedo: false as const } : {}),
      link: false,
      underline: false,
    }),
    Placeholder.configure({ placeholder }),
    Typography,
    Link.configure({
      openOnClick: false,
      autolink: true,
      defaultProtocol: 'https',
      isAllowedUri: (url, { defaultValidate }) =>
        url.startsWith('notabene-pdf:') || defaultValidate(url),
    }),
    Underline,
    Highlight.configure({ multicolor: true }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: true }),
    TableRow,
    AlignedTableCell,
    AlignedTableHeader,
    Callout,
    Toggle,
    MathInline,
    MathBlock,
    WikiLink,
    TaskRef,
    AssetImage,
    ImageDrawingJobs.configure({ onLost: forgetImageDrawingCommand }),
    Drawing,
    MindMap,
    Footnote,
    LongForm,
    Abbreviation.configure({ resolve: resolveAbbreviations }),
    Concentration.configure({ resolve: resolveConcentration }),
    WordCompletion.configure(completion),
    LectureAnchors.configure(lectureAnchors),
    // Nobody listening, nothing to notice.
    ...(transcriptEdits.onEdited ? [TranscriptEdits.configure(transcriptEdits)] : []),
  ];
}
