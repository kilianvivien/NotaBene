/**
 * One Markdown file from another app, turned into a `SourceNote`.
 *
 * The conversion itself is `notabene_core::sources::note` (plan §7 item 2),
 * shared with the desktop folder reader, which runs it natively. What stays
 * here is the webview's half: the readers' resolvers, which know their own
 * conventions (Obsidian finds an image by file name anywhere in the vault,
 * Notion only by relative path), and the two answers that belong to
 * JavaScript — which frontmatter strings are a date (`Date.parse`, in the
 * Mac's time zone) and a URL's host (`new URL()`).
 */
import { coreConvertMarkdownNote } from '@/lib/core';
import { ConvertedSourceNoteSchema } from '@/lib/schema';
import type { SourceAttachment, SourceNote } from './SourceImporter';

export type MarkdownFlavour = 'markdown' | 'obsidian' | 'notion';

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

export function extensionOf(path: string): string {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function isImagePath(path: string): boolean {
  return extensionOf(path) in IMAGE_MIME;
}

export function isMarkdownPath(path: string): boolean {
  const extension = extensionOf(path);
  return extension === 'md' || extension === 'markdown';
}

/** The image's type from its name. `assets.put` records it, and an image
 * stored as `application/octet-stream` does not render. */
export function imageMime(path: string): string {
  return IMAGE_MIME[extensionOf(path)] ?? 'application/octet-stream';
}

export function basename(path: string): string {
  return path.split('/').pop() ?? path;
}

export function stripExtension(name: string): string {
  return name.replace(/\.(?:md|markdown)$/i, '');
}

export function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

/** Join `relative` onto `directory`, resolving `.` and `..`. `null` for a path
 * that climbs out of the source — it cannot name anything we were given. */
export function joinPath(directory: string, relative: string): string | null {
  const parts = directory ? directory.split('/') : [];
  for (const part of relative.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join('/');
}

export interface ConvertInput {
  path: string;
  text: string;
  flavour: MarkdownFlavour;
  /** The reader's idea of the title, used when frontmatter has none. */
  title: string;
  folders: string[];
  sourceKey?: string;
  fileDates?: { createdAt?: string | null; updatedAt?: string | null };
  /** An image reference, decoded and without its fragment, to a picture. */
  resolveAttachment(href: string): SourceAttachment | null;
  /** A Markdown link's target to the `[[target]]` the planner should resolve:
   * a source path for a folder, a title for Notion. `null` if not a note. */
  resolveNoteLink(href: string): string | null;
}

/** The first frontmatter value that is a date, as an ISO string. */
export function firstDate(candidates: readonly string[]): string | undefined {
  for (const candidate of candidates) {
    const parsed = parseDate(candidate);
    if (parsed) return parsed;
  }
  return undefined;
}

function parseDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return undefined;
  const year = new Date(time).getUTCFullYear();
  // A frontmatter "date" of 12 is a number someone typed, not a year.
  if (year < 1970 || year > 2200) return undefined;
  return new Date(time).toISOString();
}

export function convertMarkdownNote(input: ConvertInput): SourceNote {
  const byReference = new Map<string, SourceAttachment>();
  const converted = ConvertedSourceNoteSchema.parse(
    coreConvertMarkdownNote(input.text, input.flavour, input.title, {
      attachment(href) {
        const attachment = input.resolveAttachment(href);
        if (!attachment) return null;
        byReference.set(attachment.key, attachment);
        return attachment.key;
      },
      noteLink: (href) => input.resolveNoteLink(href),
    }),
  );
  const attachments = new Map<string, SourceAttachment>();
  for (const { key, reference } of converted.attachments) {
    const attachment = byReference.get(reference);
    if (attachment) attachments.set(key, attachment);
  }
  return {
    sourceKey: input.sourceKey ?? input.path,
    displayPath: input.path,
    title: converted.title,
    markdown: converted.markdown,
    folders: input.folders,
    tags: converted.tags,
    aliases: converted.aliases,
    createdAt:
      firstDate(converted.createdCandidates) ?? input.fileDates?.createdAt ?? undefined,
    updatedAt:
      firstDate(converted.updatedCandidates) ?? input.fileDates?.updatedAt ?? undefined,
    attachments,
    warnings: converted.warnings,
  };
}
