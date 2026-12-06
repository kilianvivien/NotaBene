import { describe, expect, it, vi } from 'vitest';
import { createLayout, type LayoutGraph } from './layout';
import { createSettlingLayout, layoutService, type LayoutUpdate } from './settling';

function synthetic(count: number, groupCount = 8): LayoutGraph {
  const groups = new Int32Array(count);
  const links: number[] = [];
  for (let node = 0; node < count; node += 1) {
    groups[node] = node % 9 === 0 ? -1 : (node * 7) % groupCount;
    if (node % 3 === 0 && node >= groupCount) links.push(node, node - groupCount);
  }
  return { count, groups, groupCount, links: Uint32Array.from(links) };
}

/** A `Worker` that runs the worker's own service on this thread, one slice
 * per macrotask, as the real one does. */
class FakeWorker extends EventTarget {
  posted = 0;
  terminated = false;
  private readonly serve = layoutService(
    (update) => {
      this.posted += 1;
      if (!this.terminated)
        this.dispatchEvent(new MessageEvent<LayoutUpdate>('message', { data: update }));
    },
    (next) => setTimeout(() => !this.terminated && next(), 0),
  );
  postMessage(request: Parameters<ReturnType<typeof layoutService>>[0]) {
    setTimeout(() => this.serve(request), 0);
  }
  terminate() {
    this.terminated = true;
  }
}

async function settle(layout: { done: boolean }) {
  await vi.waitFor(() => expect(layout.done).toBe(true), { timeout: 10_000 });
}

describe('createSettlingLayout', () => {
  it('settles into exactly the picture the layout makes on this thread', async () => {
    const graph = synthetic(400);
    const worker = new FakeWorker();
    const layout = createSettlingLayout(graph, {}, () => worker as unknown as Worker);
    // The first frame draws the starting state, without waiting for the worker.
    const start = createLayout(graph);
    expect([...layout.x]).toEqual([...start.x]);
    expect(layout.advance(8)).toBe(false);

    await settle(layout);
    start.finish();
    expect([...layout.x]).toEqual([...start.x]);
    expect([...layout.y]).toEqual([...start.y]);
    expect(worker.terminated).toBe(true);
  });

  it('reports once, settled, when asked for less motion', async () => {
    const worker = new FakeWorker();
    const layout = createSettlingLayout(synthetic(300), { quiet: true }, () => {
      return worker as unknown as Worker;
    });
    await settle(layout);
    expect(worker.posted).toBe(1);
  });

  it('stops the worker when the view lets the layout go', () => {
    const worker = new FakeWorker();
    const layout = createSettlingLayout(
      synthetic(300),
      {},
      () => worker as unknown as Worker,
    );
    layout.dispose();
    expect(worker.terminated).toBe(true);
    expect(layout.done).toBe(true);
  });

  it('finishes here when the worker cannot run', () => {
    const graph = synthetic(300);
    const worker = new FakeWorker();
    const layout = createSettlingLayout(graph, {}, () => worker as unknown as Worker);
    worker.dispatchEvent(new Event('error'));
    expect(layout.done).toBe(true);
    const expected = createLayout(graph);
    expected.finish();
    expect([...layout.x]).toEqual([...expected.x]);
  });

  it('keeps a small library, or one with no Worker, on this thread', () => {
    const spawn = vi.fn(() => null);
    const small = createSettlingLayout(synthetic(50), {}, spawn);
    expect(spawn).not.toHaveBeenCalled();
    small.finish();
    expect(small.done).toBe(true);
    const unsupported = createSettlingLayout(synthetic(300), { quiet: true }, spawn);
    expect(unsupported.done).toBe(true);
  });
});
