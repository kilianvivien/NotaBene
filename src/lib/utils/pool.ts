/**
 * Run `work` over `items`, at most `limit` at a time, and return the results
 * in the order of the items.
 *
 * The first failure stops the rest: their signal is aborted, and the pool
 * waits for them to let go before it throws, so nothing is still being sent,
 * counted or written once the caller hears about it.
 */
export async function pool<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, signal: AbortSignal) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const controller = new AbortController();
  const stop = () => controller.abort(signal?.reason);
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });

  const results = new Array<R>(items.length);
  let next = 0;
  let failure: { error: unknown } | null = null;
  const lane = async () => {
    while (next < items.length && !controller.signal.aborted) {
      const at = next++;
      try {
        results[at] = await work(items[at]!, controller.signal);
      } catch (error) {
        failure ??= { error };
        // As a plain stop. Given this error as the reason, the others would
        // report it as their own, and a request that was sent as refused.
        controller.abort(new DOMException('aborted', 'AbortError'));
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, limit) }, lane));
  } finally {
    signal?.removeEventListener('abort', stop);
  }
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  if (failure) throw (failure as { error: unknown }).error;
  return results;
}
