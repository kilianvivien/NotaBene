/**
 * A graph layout that settles in a Web Worker (plan §6 item 3).
 *
 * The archived measurements put a 6,000-note layout at about a second of
 * main-thread work, sliced 8 ms a frame — every frame of it taken from the
 * canvas and from the keyboard. Here the main thread only builds the layout's
 * starting state, which is cheap and is what the first frame draws, and the
 * worker runs the iterations and posts positions back as they come.
 *
 * `x` and `y` are the arrays the view already holds; updates are copied into
 * them in place, so nothing that drew the starting state needs to learn that
 * the work moved. Where there is no `Worker` (tests, an old webview) the
 * layout runs here exactly as before.
 */
import { measureSince } from '@/lib/perf';
import {
  createLayout,
  type GraphLayout,
  type LayoutGraph,
  type LayoutOptions,
} from './layout';

/** The worker is not drawing, so it can take a whole frame per slice. */
export const LAYOUT_WORKER_SLICE_MS = 16;

export type LayoutRequest =
  | {
      kind: 'start';
      graph: LayoutGraph;
      options: { warm?: { x: Float32Array; y: Float32Array }; spread?: number };
      quiet: boolean;
    }
  | { kind: 'quiet' };

export interface LayoutUpdate {
  x: Float32Array;
  y: Float32Array;
  done: boolean;
}

/** A `GraphLayout` whose work may be elsewhere: `advance` only reports
 * whether it has ended, and `finish` asks for the settled picture without
 * waiting for it — `quiet` is the way to start one that shows only that. */
export interface SettlingLayout extends GraphLayout {
  /** Stop the worker. A layout that is replaced or unmounted must be. */
  dispose(): void;
}

export interface SettlingOptions extends LayoutOptions {
  /** Report only the settled picture: for whoever asked for less motion. */
  quiet?: boolean;
  /** Called when positions arrive, so the view can draw them. */
  onUpdate?: () => void;
}

/**
 * The worker's side, as a function of how it posts and schedules, so the
 * tests run the very code the worker does. Each `start` replaces any layout
 * still running; `quiet` silences one already under way.
 */
export function layoutService(
  post: (update: LayoutUpdate) => void,
  schedule: (next: () => void) => void,
): (request: LayoutRequest) => void {
  let quiet = false;
  let generation = 0;
  return (request) => {
    if (request.kind === 'quiet') {
      quiet = true;
      return;
    }
    quiet = request.quiet;
    const current = (generation += 1);
    const layout = createLayout(request.graph, request.options);
    const step = () => {
      if (current !== generation) return;
      const done = layout.advance(LAYOUT_WORKER_SLICE_MS);
      // Copies: the layout keeps iterating on its own arrays.
      if (done || !quiet) post({ x: layout.x.slice(), y: layout.y.slice(), done });
      // A macrotask between slices, so `terminate` lands promptly.
      if (!done) schedule(step);
    };
    step();
  };
}

/** Below this, a layout costs less than starting a worker does. */
const WORKER_MIN_NODES = 200;

function spawn(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

/** Run on this thread: no worker, or too small to be worth one. */
function local(
  graph: LayoutGraph,
  options: SettlingOptions,
  settle: () => void,
): SettlingLayout {
  const layout = createLayout(graph, options);
  const advance = layout.advance.bind(layout);
  layout.advance = (budgetMs) => {
    const done = advance(budgetMs);
    if (done) settle();
    return done;
  };
  if (options.quiet) {
    layout.finish();
    settle();
  }
  return Object.assign(layout, { dispose() {} });
}

/** `notabene-graph-settled`, once, from the request to the settled picture —
 * never for a layout disposed before it got there. */
function settledReporter(graph: LayoutGraph, worker: boolean): () => void {
  const started = performance.now();
  let reported = false;
  return () => {
    if (reported) return;
    reported = true;
    measureSince('notabene-graph-settled', started, { notes: graph.count, worker });
  };
}

export function createSettlingLayout(
  graph: LayoutGraph,
  options: SettlingOptions = {},
  makeWorker: () => Worker | null = spawn,
): SettlingLayout {
  if (graph.count < WORKER_MIN_NODES)
    return local(graph, options, settledReporter(graph, false));
  const worker = makeWorker();
  if (!worker) return local(graph, options, settledReporter(graph, false));
  const settle = settledReporter(graph, true);

  // The starting state: what the first frame draws, and the arrays the
  // worker's positions are copied into.
  const start = createLayout(graph, options);
  let done = graph.count === 0;
  let failed = false;
  worker.addEventListener('message', (event: MessageEvent<LayoutUpdate>) => {
    start.x.set(event.data.x);
    start.y.set(event.data.y);
    done = event.data.done;
    if (done) {
      worker.terminate();
      settle();
    }
    options.onUpdate?.();
  });
  // A worker that cannot run (a CSP refusal, a load failure) is not a reason
  // for the graph never to settle: run the rest here, as before.
  worker.addEventListener('error', () => {
    if (done || failed) return;
    failed = true;
    worker.terminate();
    const fallback = createLayout(graph, options);
    fallback.finish();
    start.x.set(fallback.x);
    start.y.set(fallback.y);
    done = true;
    settle();
    options.onUpdate?.();
  });
  const request: LayoutRequest = {
    kind: 'start',
    graph: {
      count: graph.count,
      groups: graph.groups,
      groupCount: graph.groupCount,
      links: graph.links,
    },
    options: {
      spread: options.spread,
      warm: options.warm ? { x: options.warm.x, y: options.warm.y } : undefined,
    },
    quiet: options.quiet ?? false,
  };
  worker.postMessage(request);

  return {
    x: start.x,
    y: start.y,
    get done() {
      return done;
    },
    // The work is elsewhere: advancing here only says whether it has ended.
    advance: () => done,
    finish() {
      if (!done) worker.postMessage({ kind: 'quiet' } satisfies LayoutRequest);
    },
    bounds: () => start.bounds(),
    dispose() {
      if (!done) worker.terminate();
      done = true;
    },
  };
}
