/**
 * Run `fn` over `items` with at most `limit` calls in flight at once.
 * Results are returned in the same order as `items`, regardless of
 * completion order. If any call rejects, the first error is thrown after
 * every already-started call settles; items not yet started are skipped.
 */
export async function mapConcurrent<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  let firstError: unknown;
  let hasError = false;

  async function worker(): Promise<void> {
    while (!hasError) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index], index);
      } catch (e) {
        if (!hasError) {
          hasError = true;
          firstError = e;
        }
        return;
      }
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (hasError) throw firstError;
  return results;
}
