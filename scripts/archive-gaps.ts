/** Pure helpers for scripts/check-blend-archive.ts. Times are end-of-hour stamps in unix seconds. */

const HOUR_S = 3600;

/** The `hours` hourly stamps ending at endS, oldest first. */
export function expectedHours(endS: number, hours: number): number[] {
  return Array.from({ length: hours }, (_, i) => endS - (hours - 1 - i) * HOUR_S);
}

/** The expected stamps with no row, oldest first. */
export function missingHours(expected: readonly number[], present: Iterable<number>): number[] {
  const have = new Set(present);
  return expected.filter((t) => !have.has(t));
}

/** Sorted hourly stamps as [first, last] runs of consecutive hours. */
export function hourRanges(stamps: readonly number[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const t of stamps) {
    const last = ranges.at(-1);
    if (last && t === last[1] + HOUR_S) last[1] = t;
    else ranges.push([t, t]);
  }
  return ranges;
}
