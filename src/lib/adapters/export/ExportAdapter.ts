import type { ManuscriptExportOptions } from '@/lib/export/manuscript';
import type { FlashcardDeck } from '@/lib/schema';

/**
 * What is being written. The desktop writer treats every format the same — it
 * is bytes to a path — but the value travels with the request so a platform
 * that needs to care can, and so a log line says "anki" rather than "markdown"
 * for a deck. `anki` and `audio` come from the study features in Phase G.
 */
export type ExportFormat =
  | 'markdown'
  | 'html'
  | 'pdf'
  | 'docx'
  | 'backup'
  | 'anki'
  | 'audio'
  | 'attachment'
  | 'svg'
  | 'png'
  /** An `.ics` of tasks (plan §19). */
  | 'calendar';

/** The formats the note export pipeline renders. The others are produced by
 * features that build their own bytes and only borrow the sink. */
export type NoteExportFormat = Exclude<
  ExportFormat,
  'backup' | 'anki' | 'audio' | 'attachment' | 'svg' | 'png' | 'calendar'
>;

export interface ExportFile {
  /** Path relative to the export root, e.g. `Analysis I/lecture-3.md`. */
  path: string;
  contents: Blob;
}

export interface ExportRequest {
  format: ExportFormat;
  files: ExportFile[];
  /** Absolute destination. Under Tauri this is user-chosen; in the browser it
   * is ignored and the bundle downloads instead. */
  destination?: string;
  /** Multi-file exports zip rather than scattering files (Calqo pattern). */
  zip?: boolean;
  suggestedName?: string;
}

export interface ExportResult {
  ok: boolean;
  /** Where the output actually landed, when the platform can say. */
  path?: string;
  error?: string;
}

export interface NoteRenderOptions {
  format: Exclude<NoteExportFormat, 'pdf'>;
  layout: 'combined' | 'separate';
  includeToc: boolean;
  language?: string;
  manuscript?: ManuscriptExportOptions;
}

export interface PreparedNoteExport {
  name: string;
  write(destination: string, signal?: AbortSignal): Promise<ExportResult>;
}

export interface ExportAdapter {
  prepareNotes(
    noteIds: string[],
    options: NoteRenderOptions,
  ): Promise<PreparedNoteExport | null>;
  writeAnki(
    deck: FlashcardDeck,
    deckPrefix: string | undefined,
    destination: string,
  ): Promise<ExportResult>;
  write(request: ExportRequest): Promise<ExportResult>;
}
