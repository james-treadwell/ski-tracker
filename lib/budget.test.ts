import { describe, expect, it, vi } from 'vitest';

vi.mock('./db/client', () => ({ db: {} }));
const { BUDGET_KEY, budgetProblem, OPEN_METEO_WARN_AT, shouldSkipShortRange } = await import('./budget');
type DayUsage = import('./budget').DayUsage;

const at = (hourUtc: number) => new Date(Date.UTC(2026, 11, 9, hourUtc, 20));
const usage = (day: string, total: number): DayUsage => ({
  day,
  total,
  bySource: [
    { source: 'open-meteo', model: 'hrrr', calls: total * 0.3, runs: 24 },
    { source: 'open-meteo-ensemble', model: 'ecmwf_ens', calls: total * 0.7, runs: 4 },
  ],
});

describe('shouldSkipShortRange', () => {
  it('never skips within budget', () => {
    expect(shouldSkipShortRange(OPEN_METEO_WARN_AT, at(13))).toBe(false);
  });

  it('skips odd UTC hours only when over budget', () => {
    expect(shouldSkipShortRange(OPEN_METEO_WARN_AT + 1, at(13))).toBe(true);
    expect(shouldSkipShortRange(OPEN_METEO_WARN_AT + 1, at(14))).toBe(false);
    expect(shouldSkipShortRange(OPEN_METEO_WARN_AT + 1, at(0))).toBe(false);
  });
});

describe('budgetProblem', () => {
  it('is null when both days are within budget', () => {
    expect(budgetProblem(usage('2026-12-08', 4912), usage('2026-12-09', 3100))).toBeNull();
  });

  it('flags yesterday over budget, naming the biggest users', () => {
    const p = budgetProblem(usage('2026-12-08', 8412), usage('2026-12-09', 3100));
    expect(p?.key).toBe(BUDGET_KEY);
    expect(p?.summary).toBe('Open-Meteo usage at 8,412 calls/day');
    expect(p?.details[0]).toBe('Yesterday (2026-12-08 UTC): 8,412 calls of 10,000 (warning above 8,000)');
    expect(p?.details[2]).toMatch(/open-meteo-ensemble\/ecmwf_ens: 5,888 calls in 4 runs\n\s+open-meteo\/hrrr/);
    expect(p?.details[3]).toMatch(/will skip/);
  });

  it('flags today over budget and says short-range is skipping', () => {
    const p = budgetProblem(usage('2026-12-08', 6000), usage('2026-12-09', 8100));
    expect(p?.summary).toBe('Open-Meteo usage at 8,100 calls/day');
    expect(p?.details[3]).toMatch(/is skipping odd UTC hours/);
  });
});
