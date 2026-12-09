/**
 * A Notion export zip, opened for reading.
 *
 * In the desktop app the archive stays on disk (`src-tauri/src/notion_import.rs`):
 * opening it returns the entry list and the Markdown pages, and a picture is
 * read only when the import stores it. Elsewhere the zip is read into memory.
 *
 * Failures are errors whose message starts with a code: `too_large:`,
 * `not_zip:`, `not_picked:`, `not_found:`.
 */
export interface NotionPage {
  path: string;
  /** Decoded as UTF-8, without a byte-order mark. */
  text: string;
}

export interface NotionArchive {
  /** Every visible entry — no folders, nothing hidden, no `__MACOSX` — in the
   * archive's order, with one level of `Part-N.zip` already unpacked. */
  paths: string[];
  pages: NotionPage[];
  /** One entry's bytes. Valid until the next `open` or `close`. */
  read(path: string): Promise<Uint8Array<ArrayBuffer>>;
}

export interface NotionArchiveAdapter {
  /** `path` must be a file the open panel returned. Opening releases the
   * export opened before it. */
  open(path: string): Promise<NotionArchive>;
  close(): Promise<void>;
}
