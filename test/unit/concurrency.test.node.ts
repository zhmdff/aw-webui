import { mapConcurrent } from '~/util/concurrency';

test('resolves with results in input order regardless of completion order', async () => {
  const delays = [30, 10, 20];
  const result = await mapConcurrent(delays, 3, (ms, i) => new Promise(r => setTimeout(() => r(i), ms)));
  expect(result).toEqual([0, 1, 2]);
});

test('never runs more than `limit` calls concurrently', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  await mapConcurrent([1, 2, 3, 4, 5, 6], 2, async () => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(r => setTimeout(r, 5));
    inFlight--;
  });
  expect(maxInFlight).toBeLessThanOrEqual(2);
  expect(maxInFlight).toBeGreaterThan(1); // proves it's actually concurrent
});

test('rejects with the first error and stops starting new items', async () => {
  let calls = 0;
  await expect(
    mapConcurrent([1, 2, 3, 4], 1, async n => {
      calls++;
      if (n === 2) throw new Error('boom');
      return n;
    })
  ).rejects.toThrow('boom');
  // limit=1: strictly sequential, so item 2 failing must stop before item 3/4 ever start
  expect(calls).toBe(2);
});

test('resolves to [] immediately for an empty input', async () => {
  const fn = jest.fn();
  expect(await mapConcurrent([], 5, fn)).toEqual([]);
  expect(fn).not.toHaveBeenCalled();
});

test('a single item behaves like a plain await', async () => {
  const result = await mapConcurrent(['only'], 5, async item => item + '!');
  expect(result).toEqual(['only!']);
});
