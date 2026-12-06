/// <reference lib="webworker" />
/**
 * The graph layout, off the render thread (plan §6 item 3). The same
 * `createLayout` the view would have run, so there is still one
 * implementation and the same library still settles into the same picture.
 */
import { layoutService, type LayoutRequest } from './settling';

const serve = layoutService(
  (update) => self.postMessage(update, [update.x.buffer, update.y.buffer]),
  (next) => setTimeout(next, 0),
);
self.addEventListener('message', (event: MessageEvent<LayoutRequest>) =>
  serve(event.data),
);
