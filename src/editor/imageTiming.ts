/**
 * `notabene-note-images`: from the click that opened a note to the moment
 * every image in it has loaded (plan §6 item 0, "note switch to a note with 20
 * images"). Images resolve their URL asynchronously in their node views, so
 * this waits for the `<img>` elements to appear as well as to load.
 */
import type { NoteDoc } from '@/lib/schema';
import { measureSince } from '@/lib/perf';

/** A note whose images never all load is not measured, rather than measured
 * as however long the student happened to stay on it. */
const GIVE_UP_MS = 30_000;

export function countAssetImages(doc: NoteDoc): number {
  let count = 0;
  const visit = (node: {
    type?: string;
    attrs?: Record<string, unknown>;
    content?: unknown[];
  }) => {
    if (node.type === 'image' && typeof node.attrs?.assetId === 'string') count += 1;
    for (const child of node.content ?? []) visit(child as typeof node);
  };
  visit(doc as Parameters<typeof visit>[0]);
  return count;
}

/** Watch `root` and report once `expected` images have loaded. Returns the
 * stop function for the note being left. */
export function watchNoteImages(
  root: HTMLElement,
  expected: number,
  openedAt: number | null,
  noteId: string,
): () => void {
  if (!expected || openedAt === null || typeof MutationObserver === 'undefined')
    return () => {};
  let stopped = false;
  const check = () => {
    if (stopped) return;
    const images = [...root.querySelectorAll<HTMLImageElement>('img[src]')];
    const loaded = images.filter((image) => image.complete && image.naturalWidth > 0);
    if (loaded.length < expected) return;
    stop();
    measureSince('notabene-note-images', openedAt, { noteId, images: expected });
  };
  const observer = new MutationObserver(check);
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['src'],
  });
  // `load` does not bubble; capture sees it on the way down.
  root.addEventListener('load', check, true);
  const timeout = setTimeout(() => stop(), GIVE_UP_MS);
  function stop() {
    stopped = true;
    observer.disconnect();
    root.removeEventListener('load', check, true);
    clearTimeout(timeout);
  }
  check();
  return stop;
}
