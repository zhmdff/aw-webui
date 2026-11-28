import { setActivePinia, createPinia } from 'pinia';

import { chunkPeriodsBySpan, queryDesktopPeriods, useActivityStore } from '~/stores/activity';
import { useCategoryStore } from '~/stores/categories';
import { createClient, getClient } from '~/util/awclient';
import * as queryTiming from '~/util/queryTiming';

describe('activity store', () => {
  setActivePinia(createPinia());
  createClient();

  const activityStore = useActivityStore();
  const categoryStore = useCategoryStore();

  beforeEach(async () => {
    await activityStore.reset();
    await activityStore.load_demo();
  });

  test('loads demo data', async () => {
    // Load
    expect(categoryStore.classes).toHaveLength(0);
    categoryStore.restoreDefaultClasses();
    expect(categoryStore.classes_unsaved_changes).toBeTruthy();
    await categoryStore.save();
    expect(categoryStore.classes_unsaved_changes).toBeFalsy();
    expect(categoryStore.classes).not.toHaveLength(0);

    // Retrieve class
    let workCat = categoryStore.get_category(['Work']);
    expect(workCat).not.toBeUndefined();
    workCat = JSON.parse(JSON.stringify(workCat)); // copy

    // Modify class
    const newRegex = 'Just testing';
    workCat.rule.regex = newRegex;
    categoryStore.updateClass(workCat);
    expect(categoryStore.get_category(['Work']).rule.regex).toEqual(newRegex);

    // Check that getters behave somewhat
    expect(categoryStore.all_categories).not.toHaveLength(0);
    expect(categoryStore.classes_hierarchy).not.toHaveLength(0);
  });

  test.each<[string, [number, string], number | null]>([
    ['day', [1, 'day'], 1],
    ['week', [1, 'week'], 1],
    ['month', [1, 'month'], 3],
    ['last30d', [30, 'day'], 3],
    ['year', [1, 'year'], null], // one request per (past) year
  ])('bounds active history requests to ~1 year each (%s)', async (_name, periodLength, calls) => {
    activityStore.active.history = {};
    activityStore.buckets.afk = ['aw-watcher-afk_test'];
    const querySpy = jest
      .spyOn(getClient(), 'query')
      .mockImplementation(async periods => periods.map(() => []));

    await activityStore.query_active_history({
      host: 'test',
      timeperiod: { start: '2020-01-01T00:00:00+00:00', length: periodLength },
    });

    const requested = querySpy.mock.calls.flatMap(call => call[0] as string[]);
    expect(querySpy).toHaveBeenCalledTimes(calls ?? requested.length);
    expect(Object.keys(activityStore.active.history).sort()).toEqual([...requested].sort());
    querySpy.mockRestore();
  });

  // Each chunk request returns one event list per period in that chunk; the
  // per-chunk results must be flattened so every period keeps its own data.
  test('keeps active history aligned with its period across chunks', async () => {
    activityStore.active.history = {};
    activityStore.buckets.afk = ['aw-watcher-afk_test'];
    const eventFor = (period: string) => ({
      timestamp: period.split('/')[0],
      duration: 1,
      data: { status: 'not-afk', period },
    });
    const querySpy = jest
      .spyOn(getClient(), 'query')
      .mockImplementation(async periods => periods.map(p => [eventFor(p as string)]));

    await activityStore.query_active_history({
      host: 'test',
      timeperiod: { start: '2020-01-01T00:00:00+00:00', length: [1, 'month'] },
    });

    expect(querySpy.mock.calls.length).toBeGreaterThan(1);
    const requested = querySpy.mock.calls.flatMap(call => call[0] as string[]);
    for (const period of requested) {
      expect(activityStore.active.history[period]).toEqual([eventFor(period)]);
    }
    querySpy.mockRestore();
  });

  test('chunkPeriodsBySpan keeps each chunk within maxDays', () => {
    const periods = [
      '2020-01-01T00:00:00Z/2020-07-01T00:00:00Z',
      '2020-07-01T00:00:00Z/2021-01-01T00:00:00Z',
      '2021-01-01T00:00:00Z/2021-01-02T00:00:00Z',
      '2021-01-02T00:00:00Z/2022-06-01T00:00:00Z',
    ];
    expect(chunkPeriodsBySpan(periods)).toEqual([
      periods.slice(0, 2),
      [periods[2]],
      [periods[3]], // longer than maxDays on its own, still sent
    ]);
    expect(chunkPeriodsBySpan([])).toEqual([]);
  });

  describe('queryDesktopPeriods', () => {
    afterEach(() => jest.restoreAllMocks());

    test('logs per-chunk timing after the batch completes', async () => {
      const periods = ['2026-01-01/2026-01-02', '2026-01-02/2026-01-03'];
      jest.spyOn(getClient(), 'query').mockResolvedValue([{ window: { duration: 1 } }]);
      const logSpy = jest.spyOn(queryTiming, 'logQueryTiming').mockImplementation(() => {});

      await queryDesktopPeriods(periods, ['query'], 'test-timing');

      expect(logSpy).toHaveBeenCalledTimes(1);
      const [name, rows, wallMs] = logSpy.mock.calls[0];
      expect(name).toBe('test-timing');
      expect(rows).toHaveLength(1); // both periods fit in one chunk
      expect(rows.every(r => typeof r.ms === 'number' && r.ms >= 0)).toBe(true);
      expect(typeof wallMs).toBe('number');
    });

    test('does not log timing for an empty periods array', async () => {
      const logSpy = jest.spyOn(queryTiming, 'logQueryTiming').mockImplementation(() => {});
      await queryDesktopPeriods([], ['query'], 'test-timing');
      expect(logSpy).not.toHaveBeenCalled();
    });

    test('sends all periods in a single batched request when they fit one chunk', async () => {
      const periods = ['2026-01-01/2026-01-02', '2026-01-02/2026-01-03', '2026-01-03/2026-01-04'];
      const querySpy = jest.spyOn(getClient(), 'query').mockImplementation(async requested =>
        (requested as string[]).map(period => ({
          window: { cat_events: [{ timestamp: period, duration: 1, data: {} }] },
        }))
      );
      const { chunks } = await queryDesktopPeriods(periods, ['query'], 'test');
      expect(querySpy).toHaveBeenCalledTimes(1);
      expect(querySpy.mock.calls[0][0]).toEqual(periods);
      expect(chunks.map(([p]) => p).sort()).toEqual([...periods].sort());
    });

    test('splits into multiple requests only when periods exceed chunkPeriodsBySpan maxDays', async () => {
      // Two ~200-day spans: together over the 366-day default, so two chunks.
      const periods = [
        '2020-01-01T00:00:00Z/2020-07-19T00:00:00Z',
        '2020-07-19T00:00:00Z/2021-02-04T00:00:00Z',
      ];
      const querySpy = jest
        .spyOn(getClient(), 'query')
        .mockImplementation(async requested => (requested as string[]).map(() => ({ window: {} })));
      await queryDesktopPeriods(periods, ['query'], 'test');
      expect(querySpy).toHaveBeenCalledTimes(2);
    });

    test('keeps each period aligned with its own result when batched', async () => {
      const periods = ['2026-01-01/2026-01-02', '2026-01-02/2026-01-03'];
      jest.spyOn(getClient(), 'query').mockImplementation(async requested =>
        (requested as string[]).map(period => ({
          window: { duration: period === periods[0] ? 1 : 2 },
        }))
      );
      const { chunks } = await queryDesktopPeriods(periods, ['query'], 'test');
      expect(chunks.find(([p]) => p === periods[0])?.[1].window?.duration).toEqual(1);
      expect(chunks.find(([p]) => p === periods[1])?.[1].window?.duration).toEqual(2);
    });

    test('still sends a single period longer than maxDays on its own', async () => {
      const period = '2020-01-01T00:00:00Z/2022-06-01T00:00:00Z'; // ~2.4 years, over the 366-day default
      const querySpy = jest
        .spyOn(getClient(), 'query')
        .mockResolvedValue([{ window: { duration: 7 } }]);
      const { merged } = await queryDesktopPeriods([period], ['query'], 'test');
      expect(querySpy).toHaveBeenCalledTimes(1);
      expect(querySpy.mock.calls[0][0]).toEqual([period]);
      expect(merged.window?.duration).toEqual(7);
    });

    test('a single period behaves exactly as before', async () => {
      const querySpy = jest
        .spyOn(getClient(), 'query')
        .mockResolvedValue([{ window: { duration: 42 } }]);
      const { merged } = await queryDesktopPeriods(['2026-01-01/2026-01-02'], ['query'], 'test');
      expect(querySpy).toHaveBeenCalledTimes(1);
      expect(merged.window?.duration).toEqual(42);
    });

    test('an empty periods array resolves without calling the client', async () => {
      const querySpy = jest.spyOn(getClient(), 'query');
      const { merged, chunks } = await queryDesktopPeriods([], ['query'], 'test');
      expect(querySpy).not.toHaveBeenCalled();
      expect(chunks).toEqual([]);
      expect(merged.window?.duration).toEqual(0);
    });

    test('rejects the whole call when a later chunk fails, without starting further chunks', async () => {
      const periods = [
        '2020-01-01T00:00:00Z/2020-07-19T00:00:00Z',
        '2020-07-19T00:00:00Z/2021-02-04T00:00:00Z',
        '2021-02-04T00:00:00Z/2021-08-23T00:00:00Z',
      ];
      let calls = 0;
      jest.spyOn(getClient(), 'query').mockImplementation(async requested => {
        calls++;
        if (calls === 2) throw new Error('server error');
        return (requested as string[]).map(() => ({ window: {} }));
      });
      await expect(queryDesktopPeriods(periods, ['query'], 'test')).rejects.toThrow(
        'server error'
      );
      expect(calls).toBe(2); // the third chunk never started
    });

    test('stops starting new chunks once aborted', async () => {
      const periods = [
        '2020-01-01T00:00:00Z/2020-07-19T00:00:00Z',
        '2020-07-19T00:00:00Z/2021-02-04T00:00:00Z',
        '2021-02-04T00:00:00Z/2021-08-23T00:00:00Z',
      ];
      const client = getClient();
      let calls = 0;
      jest.spyOn(client, 'query').mockImplementation(async requested => {
        calls++;
        client.abort(); // simulate the user navigating away mid-load
        return (requested as string[]).map(() => ({ window: {} }));
      });
      await expect(queryDesktopPeriods(periods, ['query'], 'test')).rejects.toBeTruthy();
      expect(calls).toBeLessThan(3);
    });
  });

  describe('query_category_time_by_period', () => {
    afterEach(() => jest.restoreAllMocks());

    const timeperiod = { start: '2026-01-01T00:00:00+00:00', length: [10, 'days'] as const };

    test('sends all periods in a single batched request', async () => {
      activityStore.buckets.window = ['aw-watcher-window_test'];
      activityStore.buckets.afk = ['aw-watcher-afk_test'];
      const querySpy = jest
        .spyOn(getClient(), 'query')
        .mockImplementation(async periods => periods.map(() => ({ cat_events: [] })));

      await activityStore.query_category_time_by_period({ host: 'test', timeperiod });

      expect(querySpy).toHaveBeenCalledTimes(1);
      expect(querySpy.mock.calls[0][0]).toHaveLength(10);
      expect(Object.keys(activityStore.category.by_period)).toHaveLength(10);
    });

    test('skips inactive periods locally without including them in the batched request', async () => {
      activityStore.buckets.window = ['aw-watcher-window_test'];
      activityStore.buckets.afk = ['aw-watcher-afk_test'];
      activityStore.active.events = [
        { timestamp: '2026-01-01T12:00:00+00:00', duration: 10, data: {} },
      ];
      const querySpy = jest
        .spyOn(getClient(), 'query')
        .mockImplementation(async periods => periods.map(() => ({ cat_events: [] })));

      await activityStore.query_category_time_by_period({
        host: 'test',
        timeperiod,
        dontQueryInactive: true,
      });

      // Only 2026-01-01 has recorded activity; the other 9 days resolve locally.
      expect(querySpy.mock.calls[0][0]).toHaveLength(1);
      expect(Object.keys(activityStore.category.by_period)).toHaveLength(10);
    });

    test('logs per-chunk timing after the batch completes', async () => {
      activityStore.buckets.window = ['aw-watcher-window_test'];
      activityStore.buckets.afk = ['aw-watcher-afk_test'];
      jest
        .spyOn(getClient(), 'query')
        .mockImplementation(async periods => periods.map(() => ({ cat_events: [] })));
      const logSpy = jest.spyOn(queryTiming, 'logQueryTiming').mockImplementation(() => {});

      await activityStore.query_category_time_by_period({ host: 'test', timeperiod });

      expect(logSpy).toHaveBeenCalledTimes(1);
      const [name, rows, wallMs] = logSpy.mock.calls[0];
      expect(name).toBe('categoryQuery');
      expect(rows).toHaveLength(1); // all 10 days fit in one chunk
      expect(rows.every(r => typeof r.ms === 'number' && r.ms >= 0)).toBe(true);
      expect(typeof wallMs).toBe('number');
    });
  });

  describe('query_browser_only', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const timeperiod = {
      start: '2024-01-01T00:00:00+00:00',
      length: [1, 'day'] as [number, string],
    };

    test('populates browser state from API response', async () => {
      activityStore.$patch(s => {
        s.buckets.browser = ['aw-watcher-firefox_test'];
      });
      const browserData = {
        domains: [{ data: { $domain: 'example.com' }, duration: 300 }],
        urls: [{ data: { url: 'https://example.com/' }, duration: 300 }],
        titles: [{ data: { title: 'Example Domain' }, duration: 300 }],
        duration: 300,
      };
      const querySpy = jest
        .spyOn(getClient(), 'query')
        .mockResolvedValueOnce([{ browser: browserData }]);

      await activityStore.query_browser_only({ timeperiod });

      expect(querySpy).toHaveBeenCalledTimes(1);
      expect(activityStore.browser.top_domains).toEqual(browserData.domains);
      expect(activityStore.browser.top_urls).toEqual(browserData.urls);
      expect(activityStore.browser.top_titles).toEqual(browserData.titles);
      expect(activityStore.browser.duration).toEqual(300);
    });

    test('clears browser state when API returns empty result', async () => {
      activityStore.$patch(s => {
        s.buckets.browser = ['aw-watcher-firefox_test'];
      });
      activityStore.$patch(s => {
        s.browser.top_domains = [{ data: { $domain: 'old.example.com' }, duration: 999 }] as any;
        s.browser.top_urls = [{ data: { url: 'https://old.example.com/' }, duration: 999 }] as any;
        s.browser.top_titles = [{ data: { title: 'Old Example' }, duration: 999 }] as any;
        s.browser.duration = 999;
      });
      jest.spyOn(getClient(), 'query').mockResolvedValueOnce([{}]);

      await activityStore.query_browser_only({ timeperiod });

      expect(activityStore.browser.top_domains).toBeUndefined();
      expect(activityStore.browser.top_urls).toBeUndefined();
      expect(activityStore.browser.top_titles).toBeUndefined();
      expect(activityStore.browser.duration).toBeUndefined();
    });

    test('passes all browser bucket IDs to the query', async () => {
      activityStore.$patch(s => {
        s.buckets.browser = ['aw-watcher-chrome_test', 'aw-watcher-firefox_test'];
      });
      const querySpy = jest
        .spyOn(getClient(), 'query')
        .mockResolvedValueOnce([{ browser: { domains: [], urls: [], titles: [], duration: 0 } }]);

      await activityStore.query_browser_only({ timeperiod });

      expect(querySpy).toHaveBeenCalledTimes(1);
      const queryStr = (querySpy.mock.calls[0][1] as string[]).join('\n');
      expect(queryStr).toContain('aw-watcher-chrome_test');
      expect(queryStr).toContain('aw-watcher-firefox_test');
    });
  });
});
