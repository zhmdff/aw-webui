export interface QueryTimingRow {
  period: string;
  ms: number;
}

/**
 * Prints one row per period's request duration plus a summary (requests,
 * actual wall time, and what it would have cost sequentially), so the
 * concurrency win is visible without reading the Network tab's waterfall.
 */
export function logQueryTiming(name: string, rows: QueryTimingRow[], wallMs: number): void {
  if (rows.length === 0) return;
  const sequentialMs = rows.reduce((sum, r) => sum + r.ms, 0);
  console.table(rows);
  console.log(
    `[${name}]`,
    `${rows.length} requests`,
    `${Math.round(wallMs)}ms wall`,
    `${Math.round(sequentialMs)}ms sequential`
  );
}
