/**
 * The application menu lives outside the TipTap React tree. This tiny bridge
 * lets menu and toolbar actions reach the mounted editor without putting an
 * Editor instance in global state or teaching the command layer about React.
 */
import type { DocNode } from '@/lib/schema';

export type EditorCommand =
  | 'correctSelection'
  | 'rewriteSelection'
  | 'bold'
  | 'italic'
  | 'underline'
  | 'highlight'
  | 'code'
  | 'imageDrawing'
  | 'image'
  | 'drawing'
  | 'table'
  | 'callout'
  | 'math'
  | 'footnote'
  | 'endnote'
  | 'link'
  | 'date'
  | 'wikipedia'
  | 'define'
  | 'vocabularyAdd'
  | 'vocabularyIgnore'
  | 'find';

type Runner = (command: EditorCommand) => boolean | Promise<boolean>;

export interface PdfExcerptInput {
  attachmentId: string;
  annotationId: string;
  sourceName: string;
  page: number;
  text: string;
  comment?: string;
}

type PdfExcerptInserter = (input: PdfExcerptInput) => boolean;

let runner: Runner | null = null;
export interface DictationWriter {
  noteId: string;
  append(text: string): boolean;
  close(): void;
}
let dictationWriterFactory: ((noteId: string) => DictationWriter | null) | null = null;
export function registerDictationWriterFactory(
  factory: (noteId: string) => DictationWriter | null,
): () => void {
  dictationWriterFactory = factory;
  return () => {
    if (dictationWriterFactory === factory) dictationWriterFactory = null;
  };
}
export function dictationWriterAtCaret(noteId: string): DictationWriter | null {
  return dictationWriterFactory?.(noteId) ?? null;
}
let pdfExcerptInserter: PdfExcerptInserter | null = null;

export function registerEditorCommandRunner(next: Runner): () => void {
  runner = next;
  return () => {
    if (runner === next) runner = null;
  };
}

export async function runEditorCommand(command: EditorCommand): Promise<boolean> {
  return (await runner?.(command)) ?? false;
}

export function registerPdfExcerptInserter(next: PdfExcerptInserter): () => void {
  pdfExcerptInserter = next;
  return () => {
    if (pdfExcerptInserter === next) pdfExcerptInserter = null;
  };
}

export function insertPdfExcerpt(input: PdfExcerptInput): boolean {
  return pdfExcerptInserter?.(input) ?? false;
}

/** A block of the open note, as a surface outside the editor can name it: by
 * its audio anchor, or by what it says. */
export interface BlockTarget {
  anchor?: { recordingId: string; offsetMs: number } | null;
  text?: string;
  /** The last match instead of the first: an appended transcript comes after
   * the student's own blocks, which can share its anchors. */
  last?: boolean;
}

let blockRevealer: ((target: BlockTarget) => boolean) | null = null;

export function registerBlockRevealer(
  next: (target: BlockTarget) => boolean,
): () => void {
  blockRevealer = next;
  return () => {
    if (blockRevealer === next) blockRevealer = null;
  };
}

/** Scroll a block into view without moving the caret. */
export function revealBlock(target: BlockTarget): boolean {
  return blockRevealer?.(target) ?? false;
}

/** The paragraph the caret is in, as the check dialog sends it to a model. */
export interface ParagraphTarget {
  paragraph: string;
  from: number;
  to: number;
}

/** A correction the student kept, with its offset into `ParagraphTarget`. */
export interface AcceptedCorrection {
  index: number;
  original: string;
  replacement: string;
}

/**
 * How the check dialog, which lives with the other AI dialogs outside the
 * editor, reaches the paragraph: it asks which one the caret is in when it
 * opens, and hands corrections back to be applied as one editor transaction —
 * so they autosave, version and undo like anything typed.
 */
export interface ParagraphChecker {
  current(): ParagraphTarget | null;
  /** False when the paragraph changed since it was sent, and nothing was applied. */
  apply(target: ParagraphTarget, corrections: AcceptedCorrection[]): boolean;
}

let paragraphChecker: ParagraphChecker | null = null;

export function registerParagraphChecker(next: ParagraphChecker): () => void {
  paragraphChecker = next;
  return () => {
    if (paragraphChecker === next) paragraphChecker = null;
  };
}

export function paragraphAtCaret(): ParagraphTarget | null {
  return paragraphChecker?.current() ?? null;
}

export function applyParagraphCorrections(
  target: ParagraphTarget,
  corrections: AcceptedCorrection[],
): boolean {
  return paragraphChecker?.apply(target, corrections) ?? false;
}

/**
 * How a background image → drawing job reaches the note it belongs to while
 * that note is open: the editor places the drawing as one transaction, so it
 * autosaves, versions and undoes like anything typed, and the caret stays put.
 * With the note closed there is no host and the command layer writes it.
 */
export interface ImageDrawingHost {
  /** False when the job's image is no longer in the note. */
  place(jobId: string, drawing: DocNode): boolean;
}

const imageDrawingHosts = new Map<string, ImageDrawingHost>();

export function registerImageDrawingHost(
  noteId: string,
  host: ImageDrawingHost,
): () => void {
  imageDrawingHosts.set(noteId, host);
  return () => {
    if (imageDrawingHosts.get(noteId) === host) imageDrawingHosts.delete(noteId);
  };
}

export function imageDrawingHostFor(noteId: string): ImageDrawingHost | null {
  return imageDrawingHosts.get(noteId) ?? null;
}
