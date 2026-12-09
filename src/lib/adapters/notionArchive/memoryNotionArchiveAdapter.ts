import { unzipFiles } from '@/lib/archive/zip';
import type { NotionArchiveAdapter } from './NotionArchiveAdapter';

/** The ceilings `notion_import.rs` enforces, so both readers refuse the same
 * exports. */
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 1024 * 1024 * 1024;
const MAX_ENTRIES = 20_000;

type Entries = Record<string, Uint8Array<ArrayBuffer>>;

function visible(path: string): boolean {
  return (
    !path.endsWith('/') &&
    !path.split('/').some((part) => part.startsWith('.') || part === '__MACOSX')
  );
}

/** As `notion_import.rs` reads one: a dot at the start of a name is not an
 * extension. */
function extensionOf(path: string): string {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

const isZip = (path: string) => extensionOf(path) === 'zip';
const isMarkdown = (path: string) => ['md', 'markdown'].includes(extensionOf(path));

function expandedSize(entries: Entries): number {
  return Object.values(entries).reduce((total, bytes) => total + bytes.byteLength, 0);
}

/** Notion splits a large export into `Part-1.zip`, `Part-2.zip` inside the
 * outer archive. One level of that is unpacked; deeper nesting is not.
 *
 * Every part draws on the one expansion budget the outer archive started
 * with. Giving each its own ceiling let a crafted export of fifty small parts
 * ask for fifty gigabytes. */
async function expand(entries: Entries): Promise<Entries> {
  const paths = Object.keys(entries).filter(visible);
  if (!paths.length || !paths.every(isZip)) return entries;
  let remaining = MAX_EXPANDED_BYTES - expandedSize(entries);
  const merged: Entries = {};
  for (const path of paths) {
    if (remaining <= 0) throw new Error('too_large:archive expands past its limit');
    const part = await unzipFiles(entries[path]!, { maxBytes: remaining });
    remaining -= expandedSize(part);
    Object.assign(merged, part);
  }
  return merged;
}

/**
 * The export read into memory and unzipped there — the browser shell's and
 * the tests' reader. The desktop app reads it natively instead.
 */
export function createMemoryNotionArchiveAdapter(
  readFile: (path: string) => Promise<Blob>,
): NotionArchiveAdapter {
  let open: Entries | null = null;
  return {
    async open(path) {
      open = null;
      const blob = await readFile(path);
      if (blob.size > MAX_ARCHIVE_BYTES) throw new Error('too_large:archive');
      let entries: Entries;
      try {
        entries = await expand(
          await unzipFiles(new Uint8Array(await blob.arrayBuffer()), {
            maxBytes: MAX_EXPANDED_BYTES,
          }),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          message.startsWith('too_large') ? message : `not_zip:${message}`,
          {
            cause: error,
          },
        );
      }
      const paths = Object.keys(entries).filter(visible);
      if (paths.length > MAX_ENTRIES) throw new Error('too_large:too many entries');
      const decoder = new TextDecoder();
      const pages = paths.filter(isMarkdown).map((page) => ({
        path: page,
        text: decoder.decode(entries[page]!).replace(/^\uFEFF/, ''),
      }));
      open = entries;
      const held = entries;
      return {
        paths,
        pages,
        async read(entry) {
          const bytes = open === held && visible(entry) ? held[entry] : undefined;
          if (!bytes) throw new Error('not_found:no such entry in the export');
          return bytes;
        },
      };
    },
    async close() {
      open = null;
    },
  };
}
