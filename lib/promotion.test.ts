import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./db/client', () => ({ db: {} }));
const { planTiers, SCHEDULED_CALLS_PER_RESORT, SCHEDULED_RUNS_PER_DAY, SEED_SLUGS, viewWindowStart } = await import('./promotion');
const { GLOBAL_RUNS, SHORT_RANGE_RUNS } = await import('./jobs/ingest');
const { forecastCallWeight } = await import('./sources/openMeteo');
const { SHARES } = await import('./budget');
type TierCandidate = import('./promotion').TierCandidate;
type TierPlan = import('./promotion').TierPlan;

const NOW = new Date('2026-12-13T09:30:00Z'); // the 2:30 AM MT run
/** ingest_runs: 4,904 scheduled calls on each full day 2026-12-10..12, with 20 tracked resorts. */
const MEASURED_PER_RESORT = 4_904 / 20;

let nextId = 1;
const resort = (slug: string, tier: TierCandidate['tier'], views = 0, lastViewed: string | null = null, seed = false): TierCandidate => ({
  id: nextId++,
  slug,
  name: slug.toUpperCase(),
  tier,
  seed,
  views,
  lastViewed,
});
const seeds = (n: number) => Array.from({ length: n }, (_, i) => resort(`seed-${i}`, 'tracked', 0, null, true));
const plan = (candidates: TierCandidate[], target?: number) =>
  planTiers(candidates, { now: NOW, target, perResortCalls: MEASURED_PER_RESORT, measuredYesterday: 4_904, dryRun: true });
const slugs = (rows: { slug: string }[]) => rows.map((r) => r.slug);

/** The candidates as they'd load after the plan is applied. */
const applied = (candidates: TierCandidate[], p: TierPlan) =>
  candidates.map((c) =>
    p.promotions.some((x) => x.slug === c.slug)
      ? { ...c, tier: 'tracked' as const }
      : p.demotions.some((x) => x.slug === c.slug)
        ? { ...c, tier: 'on_demand' as const }
        : c,
  );

describe('SCHEDULED_CALLS_PER_RESORT', () => {
  it('projects 298 calls a day a resort: 5,960 for the 20 seed resorts, inside the scheduled share', () => {
    expect(SCHEDULED_CALLS_PER_RESORT).toBe(298);
    expect(SCHEDULED_CALLS_PER_RESORT * 20).toBeCloseTo(5_960, 6);
    expect(SCHEDULED_CALLS_PER_RESORT * 20).toBeLessThan(SHARES.scheduled);
  });

  it('keeps the deterministic runs at 60 points under the scheduled share less the ensembles’ 824', () => {
    const POINTS = 60;
    const perDay = (runs: typeof SHORT_RANGE_RUNS, runsPerDay: number) =>
      runsPerDay * runs.reduce((sum, [model, horizon]) => sum + forecastCallWeight([model], horizon, POINTS), 0);
    const deterministic = perDay(SHORT_RANGE_RUNS, SCHEDULED_RUNS_PER_DAY['short-range']) + perDay(GLOBAL_RUNS, SCHEDULED_RUNS_PER_DAY.global);
    // Fields a model provides / 10, at least 1: 24 × (HRRR 1.5 + NBM 1.0) × 60 = 3,600, plus
    // 4 × (GFS 1.5 + ECMWF 1.0 + ICON 1.5 + GEM 1.4 + NBM 1.0) × 60 = 1,536.
    expect(deterministic).toBeCloseTo(5_136, 6);
    expect(deterministic).toBeLessThan(SHARES.scheduled - 824);
  });

  it("counts each job's runs a day from its vercel.json schedule", () => {
    const { schedules } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as {
      schedules: Record<string, { schedule: string }>;
    };
    /** Runs a day of a "minute hour * * *" cron: hours are *, *\/n or a list. */
    const runsPerDay = (cron: string) => {
      const [minute, hour, ...rest] = cron.split(' ');
      expect(minute).toMatch(/^\d+$/);
      expect(rest).toEqual(['*', '*', '*']);
      if (hour === '*') return 24;
      if (hour.startsWith('*/')) return 24 / Number(hour.slice(2));
      return hour.split(',').length;
    };
    for (const [job, runs] of Object.entries(SCHEDULED_RUNS_PER_DAY)) expect(runsPerDay(schedules[job].schedule), job).toBe(runs);
  });
});

describe('SEED_SLUGS', () => {
  it('holds the 20 resorts in data/resorts.json', () => {
    expect(SEED_SLUGS.size).toBe(20);
    expect(SEED_SLUGS.has('vail')).toBe(true);
  });
});

const utcDayOf = (d: Date) => d.toISOString().slice(0, 10);

describe('viewWindowStart', () => {
  it('counts today and the 14 UTC days before it', () => {
    expect(viewWindowStart(new Date('2026-12-13T00:00:00Z'))).toBe('2026-11-29');
    expect(viewWindowStart(NOW)).toBe('2026-11-29');
    expect(viewWindowStart(new Date('2026-12-13T23:59:59Z'))).toBe('2026-11-29');
    expect(viewWindowStart(new Date('2026-12-14T00:00:00Z'))).toBe('2026-11-30');
  });

  it('never drops a view from less than 14 days ago, at the hour the job runs', () => {
    const run = new Date('2026-12-13T09:30:00Z'); // 2:30 AM MT
    const lastView = new Date('2026-11-29T23:59:00Z'); // 13 days 9.5 hours before the run
    expect(utcDayOf(lastView) >= viewWindowStart(run)).toBe(true);
  });
});

describe('planTiers', () => {
  it('never demotes a seed resort; demotes other tracked resorts with no views in the window', () => {
    const candidates = [
      ...seeds(20),
      resort('stale', 'tracked', 0, '2026-11-28'), // last view a day before the window
      resort('kept', 'tracked', 1, '2026-11-29'), // a view on the window's first day
    ];
    const p = plan(candidates);
    expect(p.demotions).toEqual([{ slug: 'stale', name: 'STALE', lastViewed: '2026-11-28' }]);
    expect(p.trackedBefore).toBe(22);
    expect(p.trackedAfter).toBe(21);
  });

  it('promotes the most viewed first and stops before the projection passes 8,000', () => {
    // 245.2 a resort: 32 tracked project to 7,846.4, a 33rd would be 8,091.6.
    const wanted = Array.from({ length: 30 }, (_, i) => resort(`r-${String(i).padStart(2, '0')}`, 'on_demand', 100 - i, '2026-12-12'));
    const p = plan([...seeds(20), ...wanted, resort('unviewed', 'on_demand')]);

    expect(slugs(p.promotions)).toEqual(slugs(wanted.slice(0, 12)));
    expect(p.trackedAfter).toBe(32);
    expect(p.projectedBefore).toBe(4_904);
    expect(p.projectedAfter).toBe(7_846.4);
    expect(slugs(p.leftOut)).toEqual(slugs(wanted.slice(12, 22))); // the next 10
  });

  it('ranks ties by the most recent view, then by slug', () => {
    const p = plan(
      [
        ...seeds(20),
        resort('b-older', 'on_demand', 5, '2026-12-10'),
        resort('c-newer', 'on_demand', 5, '2026-12-12'),
        resort('a-newer', 'on_demand', 5, '2026-12-12'),
        resort('d-most', 'on_demand', 6, '2026-12-01'),
      ],
      23 * MEASURED_PER_RESORT,
    );
    expect(slugs(p.promotions)).toEqual(['d-most', 'a-newer', 'c-newer']);
    expect(slugs(p.leftOut)).toEqual(['b-older']);
  });

  it('frees room with demotions before promoting', () => {
    const candidates = [
      ...seeds(20),
      ...Array.from({ length: 10 }, (_, i) => resort(`busy-${i}`, 'tracked', 3, '2026-12-12')),
      resort('idle-1', 'tracked'),
      resort('idle-2', 'tracked'),
      resort('wanted-1', 'on_demand', 9, '2026-12-12'),
      resort('wanted-2', 'on_demand', 8, '2026-12-12'),
      resort('wanted-3', 'on_demand', 7, '2026-12-12'),
    ];
    const p = plan(candidates); // 32 tracked: full until the two idle ones go
    expect(slugs(p.demotions)).toEqual(['idle-1', 'idle-2']);
    expect(slugs(p.promotions)).toEqual(['wanted-1', 'wanted-2']);
    expect(slugs(p.leftOut)).toEqual(['wanted-3']);
    expect(p.trackedAfter).toBe(32);
  });

  it('changes nothing when planned again on its own result', () => {
    const candidates = [
      ...seeds(20),
      resort('idle', 'tracked'),
      ...Array.from({ length: 15 }, (_, i) => resort(`r-${i}`, 'on_demand', 20 - i, '2026-12-12')),
    ];
    const first = plan(candidates);
    expect(first.promotions.length).toBeGreaterThan(0);
    const second = plan(applied(candidates, first));
    expect(second.promotions).toEqual([]);
    expect(second.demotions).toEqual([]);
    expect(second.trackedAfter).toBe(first.trackedAfter);
  });
});
