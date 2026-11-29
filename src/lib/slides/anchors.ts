/**
 * The slide a block was typed against (plan §4 item 6). Pure, and shared by
 * the editor extension that sets anchors, the slide pane they lead back to,
 * and the lecture review, which reads the page for its vocabulary.
 */
export interface SlideAnchor {
  attachmentId: string;
  /** 1-based, as pdfjs counts. */
  page: number;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PAGE = 99_999;

/** `attachmentId@page` in HTML, the object in JSON. */
export function parseSlideAnchor(value: unknown): SlideAnchor | null {
  if (typeof value === 'string') {
    const match = /^([A-Za-z0-9_-]{1,64})@([1-9]\d{0,4})$/.exec(value);
    return match ? { attachmentId: match[1]!, page: Number(match[2]) } : null;
  }
  if (value && typeof value === 'object') {
    const { attachmentId, page } = value as Record<string, unknown>;
    if (
      typeof attachmentId === 'string' &&
      ID.test(attachmentId) &&
      typeof page === 'number' &&
      Number.isInteger(page) &&
      page >= 1 &&
      page <= MAX_PAGE
    ) {
      return { attachmentId, page };
    }
  }
  return null;
}

export function slideKey({ attachmentId, page }: SlideAnchor): string {
  return `${attachmentId}@${page}`;
}
