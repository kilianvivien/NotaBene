import { assets, documentImporter } from '@/lib/adapters';
import type { NoteUnit } from '@/lib/review/lecture';
import type { Attachment } from '@/lib/schema';
import { slideKey } from '@/lib/slides/anchors';

/** The text of every slide the student's blocks were typed against. A deck
 * removed since is simply not there; one that will not open is counted, because
 * whoever asked goes on without it and should say so. */
export async function slideTexts(
  units: NoteUnit[],
  attachments: Attachment[],
  signal?: AbortSignal,
): Promise<{ texts: Map<string, string>; unread: number }> {
  const pages = new Map<string, Set<number>>();
  for (const { slide } of units) {
    if (!slide) continue;
    pages.set(
      slide.attachmentId,
      (pages.get(slide.attachmentId) ?? new Set()).add(slide.page),
    );
  }
  const texts = new Map<string, string>();
  let unread = 0;
  for (const attachment of attachments) {
    const wanted = pages.get(attachment.id);
    if (!wanted || signal?.aborted) continue;
    try {
      const read = await documentImporter.pdfPageTexts(
        { assetId: attachment.assetId, load: () => assets.get(attachment.assetId) },
        wanted,
        { signal },
      );
      for (const [page, text] of read) {
        texts.set(slideKey({ attachmentId: attachment.id, page }), text);
      }
    } catch {
      unread += 1;
    }
  }
  return { texts, unread };
}
