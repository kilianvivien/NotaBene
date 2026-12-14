/**
 * Saving a web page as an attachment.
 *
 * Three steps, none of them clever: fetch the bytes through Rust, reduce them
 * to the article as Markdown, and store that as an ordinary attachment whose
 * name ends in `.md`. The last part is the trick — a `.md` attachment already
 * previews (`AttachmentDocumentPreview`) and already converts to a note (the
 * document importer treats Markdown as passthrough), so neither of those paths
 * needed a line of new code.
 *
 * Nothing here runs on its own. A page is fetched when the student asks for it
 * and at no other time.
 */
import { z } from 'zod';
import { assets, library, web } from '@/lib/adapters';
import { AttachmentSchema, newId, type Attachment } from '@/lib/schema';
import { invalidateAttachments } from '@/lib/state/libraryChanges';
import { fail, ok, USER, type CommandContext, type CommandResult } from './types';

const LinkInput = z.object({
  noteId: z.string().min(1),
  url: z.string().url(),
});
export type AttachWebLinkInput = z.input<typeof LinkInput>;

/**
 * Normalise what someone pasted.
 *
 * A bare `example.com/article` is what people type; assuming `https` is both
 * what they meant and the safer of the two guesses.
 */
export function normaliseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  return /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** Turn a `code:message` rejection from the fetch layer into a command result. */
function fetchFailure<T>(error: unknown): CommandResult<T> {
  const raw = error instanceof Error ? error.message : String(error);
  const code = raw.split(':', 1)[0] ?? '';
  // The guard refusals are the student's mistake to correct, not a storage
  // fault, so they read as invalid input rather than as a broken app.
  const invalid = [
    'refused_scheme',
    'refused_host',
    'invalid_url',
    'not_html',
    'too_large',
    'empty_page',
    'unsupported',
  ];
  return fail(invalid.includes(code) ? 'invalid_input' : 'storage_failed', raw);
}

async function snapshot(
  url: string,
): Promise<CommandResult<{ name: string; markdown: string; finalUrl: string }>> {
  let page;
  try {
    page = await web.fetchPage(url);
  } catch (error) {
    return fetchFailure(error);
  }

  try {
    // With Readability, on the first page saved rather than at launch.
    const { extractPage, snapshotFilename, snapshotMarkdown } =
      await import('@/lib/import/webPage');
    const article = extractPage(page.html, page.finalUrl);
    return ok({
      name: snapshotFilename(article.title),
      markdown: snapshotMarkdown(article, page.finalUrl, new Date().toISOString()),
      finalUrl: page.finalUrl,
    });
  } catch (error) {
    return fetchFailure(error);
  }
}

export async function attachWebLinkCommand(
  input: AttachWebLinkInput,
  _context: CommandContext = USER,
): Promise<CommandResult<Attachment>> {
  const parsed = LinkInput.safeParse({ ...input, url: normaliseUrl(input.url) });
  if (!parsed.success) {
    return fail('invalid_input', 'invalid link', parsed.error.issues);
  }

  const taken = await snapshot(parsed.data.url);
  if (!taken.ok) return taken;

  const fetchedAt = new Date().toISOString();
  const blob = new Blob([taken.value.markdown], { type: 'text/markdown' });

  try {
    const asset = await assets.put(blob, { mime: 'text/markdown' });
    const attachment = AttachmentSchema.parse({
      id: newId(),
      noteId: parsed.data.noteId,
      assetId: asset.id,
      name: taken.value.name,
      createdAt: fetchedAt,
      annotations: [],
      // The address that answered, not the one that was typed: that is what a
      // later re-fetch should ask for, and what the citation should credit.
      url: taken.value.finalUrl,
      fetchedAt,
    });
    await library.upsertAttachment(attachment);
    invalidateAttachments();
    return ok(attachment);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

/**
 * Failures that say the address itself is wrong. Everything else — a bot wall,
 * a timeout, being offline, a PDF behind the link — leaves a perfectly good
 * address the student still wants to keep.
 */
const ADDRESS_REFUSALS = ['refused_scheme', 'refused_host', 'invalid_url', 'unsupported'];

/** Whether a failed `attachWebLinkCommand` may still keep the bare link. */
export function canKeepLinkOnly(message: string): boolean {
  const code = message.split(':', 1)[0] ?? '';
  return !ADDRESS_REFUSALS.includes(code);
}

/**
 * Keep the address when the page itself could not be read.
 *
 * Still an ordinary `.md` attachment, holding only the link, so it lists,
 * previews and exports like a snapshot. `fetchedAt: null` is what marks it as
 * not yet fetched, and `url` is what lets "Fetch again" turn it into a real
 * snapshot later without a second row.
 */
export async function attachLinkOnlyCommand(
  input: AttachWebLinkInput,
  _context: CommandContext = USER,
): Promise<CommandResult<Attachment>> {
  const parsed = LinkInput.safeParse({ ...input, url: normaliseUrl(input.url) });
  if (!parsed.success) {
    return fail('invalid_input', 'invalid link', parsed.error.issues);
  }
  const url = parsed.data.url;
  const address = new URL(url);
  if (!['http:', 'https:'].includes(address.protocol)) {
    return fail('invalid_input', 'refused_scheme:only web links can be kept');
  }
  const label = `${address.hostname.replace(/^www\./, '')}${address.pathname}`.replace(
    /\/+$/,
    '',
  );
  const markdown = `# ${label}\n\n[${url}](${url})\n`;

  try {
    const { snapshotFilename } = await import('@/lib/import/webPage');
    const asset = await assets.put(new Blob([markdown], { type: 'text/markdown' }), {
      mime: 'text/markdown',
    });
    const attachment = AttachmentSchema.parse({
      id: newId(),
      noteId: parsed.data.noteId,
      assetId: asset.id,
      name: snapshotFilename(label),
      createdAt: new Date().toISOString(),
      annotations: [],
      url,
      fetchedAt: null,
    });
    await library.upsertAttachment(attachment);
    invalidateAttachments();
    return ok(attachment);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

/**
 * Take the snapshot again.
 *
 * A new asset and a new `fetchedAt` on the same attachment row, so the note
 * keeps pointing at one thing rather than accumulating a copy per visit. The
 * old asset is left to the garbage collector that already sweeps unreferenced
 * blobs.
 */
export async function refetchWebLinkCommand(
  attachment: Attachment,
  _context: CommandContext = USER,
): Promise<CommandResult<Attachment>> {
  if (!attachment.url) {
    return fail('invalid_input', 'that attachment is a file, not a link');
  }

  const taken = await snapshot(attachment.url);
  if (!taken.ok) return taken;

  const fetchedAt = new Date().toISOString();
  const blob = new Blob([taken.value.markdown], { type: 'text/markdown' });

  try {
    const asset = await assets.put(blob, { mime: 'text/markdown' });
    const updated = AttachmentSchema.parse({
      ...attachment,
      assetId: asset.id,
      name: taken.value.name,
      url: taken.value.finalUrl,
      fetchedAt,
      // Highlights were anchored to the old text and would point at the wrong
      // words in a page that has since been edited. Dropping them is honest;
      // keeping them would be a quiet lie about what was highlighted.
      annotations: [],
    });
    await library.upsertAttachment(updated);
    invalidateAttachments();
    return ok(updated);
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}
