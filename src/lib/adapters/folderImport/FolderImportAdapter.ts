/**
 * Reading a folder of notes another app wrote, behind the platform boundary.
 *
 * The desktop build walks and reads in Rust (`src-tauri/src/folder_import.rs`),
 * because `fs` is scoped to four directories and a vault lives wherever its
 * owner put it. Rust also owns the folder picker: a root the student did not
 * choose in the native panel is refused, so this interface has no way to name
 * one. Nothing here writes; readers and the command layer decide what becomes
 * a note.
 */

export interface FolderEntry {
  /** Relative to the root, `/`-separated. */
  path: string;
  bytes: number;
  modifiedAt: string | null;
  createdAt: string | null;
}

export interface FolderSkip {
  path: string;
  /** `symlink`, `tooLarge`, `tooDeep`, `unreadable`. */
  reason: string;
}

export interface FolderManifest {
  root: string;
  files: FolderEntry[];
  skipped: FolderSkip[];
  /** The walk stopped at its file ceiling; what follows was never seen. */
  truncated: boolean;
}

/** `folder_import_notes`'s answer: the walk's own findings, and the core's
 * folder reader's scan, untrusted until the reader parses it. */
export interface FolderNotes {
  root: string;
  skipped: FolderSkip[];
  truncated: boolean;
  scan: unknown;
}

export interface FolderNotesOptions {
  signal?: AbortSignal;
  onProgress?(progress: { done: number; total: number }): void;
}

export interface FolderImportAdapter {
  /** False on a build that cannot read folders at all — the choice stays
   * visible and disabled rather than disappearing. */
  readonly supported: boolean;
  /** Open the folder panel. `null` when the student cancelled. */
  pickFolder(): Promise<string | null>;
  scan(root: string): Promise<FolderManifest>;
  readText(root: string, paths: string[]): Promise<Map<string, string>>;
  /** Walk, read and convert every note in one call — the core's folder
   * reader (`notabene_core::sources::folder`). Pictures stay where they are
   * until `readBytes`. */
  readNotes(
    root: string,
    flavour: 'markdown' | 'obsidian',
    options?: FolderNotesOptions,
  ): Promise<FolderNotes>;
  readBytes(root: string, paths: string[]): Promise<Map<string, Blob>>;
}
