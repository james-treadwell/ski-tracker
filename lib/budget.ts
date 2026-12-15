/**
 * Open-Meteo free-tier budget: 10,000 calls a day, split into shares.
 *
 * - scheduled: 8,000. The cron jobs (tracked resorts). Soft: the jobs are sized to stay well under it,
 *   and the short-range job sheds load when it's passed.
 * - on_demand: 1,500. Refreshes of on-demand resorts' pages (lib/on-demand.ts). Hard: every request
 *   attempt first reserves its weight in open_meteo_on_demand (reserveOnDemand), and a denied
 *   reservation sends nothing.
 * - The remaining 500 is headroom for retries and drift.
 *
 * Each run's ingest_runs.calls_used holds the estimated weight of every request it made (retries
 * included; see callWeight in lib/sources/openMeteo.ts). On-demand refreshes are recorded as
 * ON_DEMAND_SOURCE runs, so openMeteoUsage sees both shares. Days are UTC.
 *
 * - The daily observations job emails when yesterday's or today's scheduled use is over its share, or
 *   the total is over 9,500.
 * - While today's scheduled use is over its share, the short-range job skips its Open-Meteo requests
 *   every other hour (odd UTC hours); the blend still runs on the latest data.
 */
import { and, gte, like, lt, sql } from 'drizzle-orm';
import { db } from './db/client';
import { ingestRuns, openMeteoOnDemand } from './db/schema';
import type { Problem } from './alerts';

export const OPEN_METEO_DAILY_LIMIT = 10_000;
export const SHARES = { scheduled: 8_000, on_demand: 1_500 } as const;
/** Alert when a day's total passes this, whichever share used it. */
export const OPEN_METEO_TOTAL_WARN_AT = 9_500;
export const BUDGET_KEY = 'open-meteo-budget';
/** ingest_runs.source of an on-demand refresh; the run holds the refresh's calls. */
export const ON_DEMAND_SOURCE = 'open-meteo-on-demand';

const DAY_MS = 86_400_000;
const utcDayStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const utcDay = (d: Date) => utcDayStart(d).toISOString().slice(0, 10);
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

/** Scheduled use over its share today and an odd UTC hour: skip this hour's short-range requests. */
export function shouldSkipShortRange(scheduledToday: number, now: Date): boolean {
  return scheduledToday > SHARES.scheduled && now.getUTCHours() % 2 === 1;
}

export interface DayUsage {
  day: string; // YYYY-MM-DD, UTC
  total: number;
  scheduled: number;
  onDemand: number;
  bySource: { source: string; model: string | null; calls: number; runs: number }[];
}

const overBudget = (d: DayUsage) => d.scheduled > SHARES.scheduled || d.total > OPEN_METEO_TOTAL_WARN_AT;

/**
 * A budget problem when yesterday or today so far has scheduled use over its share, or a total over
 * OPEN_METEO_TOTAL_WARN_AT. On-demand use at its share is normal: refreshes wait for the next day.
 */
export function budgetProblem(yesterday: DayUsage, today: DayUsage): Problem | null {
  const over = [yesterday, today].filter(overBudget);
  if (over.length === 0) return null;
  const worst = over.reduce((a, b) => (b.total > a.total ? b : a));
  const line = (d: DayUsage, label: string) =>
    `${label} (${d.day} UTC): ${fmt(d.total)} calls of ${fmt(OPEN_METEO_DAILY_LIMIT)} (warning above ${fmt(OPEN_METEO_TOTAL_WARN_AT)}); ` +
    `scheduled ${fmt(d.scheduled)} of ${fmt(SHARES.scheduled)}, on-demand ${fmt(d.onDemand)} of ${fmt(SHARES.on_demand)}`;
  const breakdown = [...worst.bySource]
    .sort((a, b) => b.calls - a.calls)
    .map((s) => `  ${s.model ? `${s.source}/${s.model}` : s.source}: ${fmt(s.calls)} calls in ${s.runs} runs`);
  return {
    key: BUDGET_KEY,
    summary: `Open-Meteo usage at ${fmt(worst.total)} calls/day`,
    details: [
      line(yesterday, 'Yesterday'),
      line(today, 'Today so far'),
      `Biggest users on ${worst.day}:\n${breakdown.join('\n')}`,
      today.scheduled > SHARES.scheduled
        ? 'The short-range job is skipping odd UTC hours until the day ends.'
        : `The short-range job will skip odd UTC hours if today's scheduled use goes over ${fmt(SHARES.scheduled)} too.`,
    ],
  };
}

/** Calls are counted to the hundredth, rounded up, so a reservation never undercounts a request's weight. */
export const roundUpCalls = (calls: number) => Math.ceil(calls * 100 - 1e-6) / 100;

/**
 * Today's on-demand count after reserving `calls`, or null (nothing reserved) when that would pass the
 * on-demand share. reserveOnDemand applies the same rule in one statement.
 */
export function reserveOnDemandCalls(used: number, calls: number, share: number = SHARES.on_demand): number | null {
  if (!(calls > 0)) throw new Error(`reservation must be positive, got ${calls}`);
  const next = Math.round((used + roundUpCalls(calls)) * 100) / 100;
  return next <= share ? next : null;
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/**
 * Reserve `calls` of today's (UTC) on-demand share before sending the request they pay for. True if
 * reserved; false if that would pass the share, in which case nothing changes.
 *
 * One statement, so concurrent reservations never overshoot: a conflicting insert waits for the row
 * lock and re-checks the WHERE against the committed count. The SELECT … WHERE guards the day's first
 * reservation, which inserts instead of updating.
 */
export async function reserveOnDemand(calls: number, now = new Date()): Promise<boolean> {
  if (!(calls > 0)) throw new Error(`reservation must be positive, got ${calls}`);
  const n = roundUpCalls(calls);
  const { rows } = await db.execute(sql`
    INSERT INTO ${openMeteoOnDemand} AS c (day, calls)
    SELECT ${utcDay(now)}::date, ${n}::numeric WHERE ${n}::numeric <= ${SHARES.on_demand}
    ON CONFLICT (day) DO UPDATE SET calls = c.calls + excluded.calls
    WHERE c.calls + excluded.calls <= ${SHARES.on_demand}
    RETURNING c.calls
  `);
  return rows.length === 1;
}

/** Open-Meteo calls (every source starting "open-meteo") started on `day`'s UTC date, split by share. */
export async function openMeteoUsage(day: Date): Promise<DayUsage> {
  const from = utcDayStart(day);
  const to = new Date(from.getTime() + DAY_MS);
  const rows = await db
    .select({
      source: ingestRuns.source,
      model: ingestRuns.model,
      calls: sql<number>`sum(${ingestRuns.callsUsed})::int`,
      runs: sql<number>`count(*)::int`,
    })
    .from(ingestRuns)
    .where(and(like(ingestRuns.source, 'open-meteo%'), gte(ingestRuns.startedAt, from), lt(ingestRuns.startedAt, to)))
    .groupBy(ingestRuns.source, ingestRuns.model);
  const bySource = rows.map((r) => ({ ...r, calls: Number(r.calls), runs: Number(r.runs) }));
  const sum = (xs: typeof bySource) => xs.reduce((a, r) => a + r.calls, 0);
  const onDemand = sum(bySource.filter((r) => r.source === ON_DEMAND_SOURCE));
  const total = sum(bySource);
  return { day: utcDay(from), total, scheduled: total - onDemand, onDemand, bySource };
}

/** For the daily job's alerts: yesterday's full day and today so far. */
export async function checkOpenMeteoBudget(now: Date): Promise<Problem | null> {
  const [yesterday, today] = await Promise.all([openMeteoUsage(new Date(now.getTime() - DAY_MS)), openMeteoUsage(now)]);
  return budgetProblem(yesterday, today);
}
