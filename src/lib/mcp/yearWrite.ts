import type { McpBridgeRequest } from '@/lib/adapters';
import { measureSince } from '@/lib/perf';

// Only the external year-fixture client sends this marker. A native completion
// may precede the list refresh, so wait for the exact title on the right surface.
export function watchYearWrite(request: McpBridgeRequest) {
  if (
    request.client?.name !== 'NotaBene year benchmark' ||
    request.method !== 'update_note'
  )
    return;
  const args = request.args;
  if (
    !args ||
    typeof args !== 'object' ||
    !('noteId' in args) ||
    args.noteId !== 'year-1' ||
    !('title' in args) ||
    typeof args.title !== 'string'
  )
    return;
  const title = args.title;
  const match = /^NB-year (held|native) \d{1,3} (\d{13}\.\d{3})$/.exec(title);
  const route = request.nativeOutcome ? 'native' : 'held';
  if (!match || match[1] !== route) return;
  const start = Number(match[2]) - performance.timeOrigin;
  if (!Number.isFinite(start) || start < 0 || start > performance.now()) return;

  function visible() {
    const element =
      route === 'held'
        ? document.querySelector<HTMLTextAreaElement>('textarea[data-editor-title]')
        : document.querySelector<HTMLElement>(
            '.nb-note-row[data-note-id="year-1"] .truncate',
          );
    if (
      !element ||
      (element instanceof HTMLTextAreaElement ? element.value : element.textContent) !==
        title
    )
      return false;
    const rect = element.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + 2, rect.top + rect.height / 2);
    return top !== null && element.contains(top);
  }

  function frame() {
    if (document.visibilityState !== 'visible' || performance.now() - start > 2000)
      return;
    if (!visible()) {
      requestAnimationFrame(frame);
      return;
    }
    // Same frame boundary as afterPaint. Discard a superseded or hidden edit.
    setTimeout(() => {
      if (document.visibilityState === 'visible' && visible())
        measureSince('notabene-mcp-write-paint', start, { route });
    }, 0);
  }
  if (document.visibilityState === 'visible') requestAnimationFrame(frame);
}
