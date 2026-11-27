import { logQueryTiming } from '~/util/queryTiming';

describe('logQueryTiming', () => {
  afterEach(() => jest.restoreAllMocks());

  test('logs a table with one row per period and its duration', () => {
    const table = jest.spyOn(console, 'table').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    logQueryTiming('test', [
      { period: '2026-01-01/2026-01-02', ms: 120 },
      { period: '2026-01-02/2026-01-03', ms: 80 },
    ], 150);
    expect(table).toHaveBeenCalledWith([
      { period: '2026-01-01/2026-01-02', ms: 120 },
      { period: '2026-01-02/2026-01-03', ms: 80 },
    ]);
  });

  test('summary line reports request count, wall time, and sequential-equivalent time', () => {
    jest.spyOn(console, 'table').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    logQueryTiming('test', [
      { period: '2026-01-01/2026-01-02', ms: 120 },
      { period: '2026-01-02/2026-01-03', ms: 80 },
    ], 150);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('test'),
      expect.stringContaining('2 requests'),
      expect.stringContaining('150ms wall'),
      expect.stringContaining('200ms sequential')
    );
  });

  test('does nothing for an empty set of rows', () => {
    const table = jest.spyOn(console, 'table').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    logQueryTiming('test', [], 0);
    expect(table).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});
