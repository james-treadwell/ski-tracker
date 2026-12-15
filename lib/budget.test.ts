import { describe, expect, it, vi } from 'vitest';

vi.mock('./db/client', () => ({ db: {} }));
const { BUDGET_KEY, budgetProblem, reserveOnDemandCalls, SHARES, shouldSkipShortRange } = await import('./budget');
type DayUsage = import('./budget').DayUsage;

const at = (hourUtc: number) => new Date(Date.UTC(2026, 11, 9, hourUtc, 20));
const usage = (day: string, scheduled: number, onDemand = 0): DayUsage => ({
  day,
  total: scheduled + onDemand,
  scheduled,
  onDemand,
  bySource: [
    { source: 'open-meteo', model: 'hrrr', calls: scheduled * 0.3, runs: 24 },
    { source: 'open-meteo-ensemble', model: 'ecmwf_ens', calls: scheduled * 0.7, runs: 4 },
    ...(onDemand ? [{ source: 'open-meteo-on-demand', model: null, calls: onDemand, runs: 70 }] : []),
  ],
});

describe('shouldSkipShortRange', () => {
  it('never skips within the scheduled share', () => {
    expect(shouldSkipShortRange(8_000, at(13))).toBe(false);
  });

  it('skips odd UTC hours only when scheduled use is over its share', () => {
    expect(shouldSkipShortRange(8_001, at(13))).toBe(true);
    expect(shouldSkipShortRange(8_001, at(14))).toBe(false);
    expect(shouldSkipShortRange(8_001, at(0))).toBe(false);
  });
});

describe('budgetProblem', () => {
  it('is null when both days are within budget', () => {
    expect(budgetProblem(usage('2026-12-08', 4912), usage('2026-12-09', 3100))).toBeNull();
  });

  it('is null when on-demand traffic fills its share on top of a full scheduled share', () => {
    expect(budgetProblem(usage('2026-12-08', 7_900, 1_500), usage('2026-12-09', 3100, 200))).toBeNull();
  });

  it('flags yesterday with scheduled use over its share, naming the biggest users', () => {
    const p = budgetProblem(usage('2026-12-08', 8412), usage('2026-12-09', 3100));
    expect(p?.key).toBe(BUDGET_KEY);
    expect(p?.summary).toBe('Open-Meteo usage at 8,412 calls/day');
    expect(p?.details[0]).toBe(
      'Yesterday (2026-12-08 UTC): 8,412 calls of 10,000 (warning above 9,500); scheduled 8,412 of 8,000, on-demand 0 of 1,500',
    );
    expect(p?.details[2]).toMatch(/open-meteo-ensemble\/ecmwf_ens: 5,888 calls in 4 runs\n\s+open-meteo\/hrrr/);
    expect(p?.details[3]).toMatch(/will skip/);
  });

  it('flags a total over 9,500 even with scheduled use inside its share', () => {
    const p = budgetProblem(usage('2026-12-08', 6000), usage('2026-12-09', 7_990, 1_520));
    expect(p?.summary).toBe('Open-Meteo usage at 9,510 calls/day');
    expect(p?.details[1]).toMatch(/scheduled 7,990 of 8,000, on-demand 1,520 of 1,500$/);
    expect(p?.details[3]).toMatch(/will skip/);
  });

  it('flags today over budget and says short-range is skipping', () => {
    const p = budgetProblem(usage('2026-12-08', 6000), usage('2026-12-09', 8100));
    expect(p?.summary).toBe('Open-Meteo usage at 8,100 calls/day');
    expect(p?.details[3]).toMatch(/is skipping odd UTC hours/);
  });
});

describe('the on-demand share (hard cap)', () => {
  it('grants reservations up to exactly the share, then denies the next', () => {
    let used = 0;
    for (let i = 0; i < 1_500; i++) {
      const next = reserveOnDemandCalls(used, 1);
      expect(next).toBe(i + 1);
      used = next!;
    }
    expect(used).toBe(SHARES.on_demand);
    expect(reserveOnDemandCalls(used, 1)).toBeNull();
    expect(reserveOnDemandCalls(used, 0.01)).toBeNull();
  });

  it('denies a reservation that would pass the share, leaving room for a smaller one', () => {
    expect(reserveOnDemandCalls(1_490, 10.3)).toBeNull();
    expect(reserveOnDemandCalls(1_490, 10)).toBe(1_500);
    expect(reserveOnDemandCalls(0, 1_500.01)).toBeNull();
  });

  it('counts fractional weights to the hundredth, rounding up', () => {
    expect(reserveOnDemandCalls(0, 7.2)).toBe(7.2);
    expect(reserveOnDemandCalls(7.2, 5.1)).toBe(12.3);
    expect(reserveOnDemandCalls(0, 0.001)).toBe(0.01);
  });

  it('rejects a reservation that is not positive', () => {
    expect(() => reserveOnDemandCalls(0, 0)).toThrow();
    expect(() => reserveOnDemandCalls(0, -1)).toThrow();
  });
});
