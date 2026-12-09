/**
 * Open-Meteo free-tier budget. The limit is 10,000 calls a day; we warn above 8,000.
 *
 * Each run's ingest_runs.calls_used holds the estimated weight of every request it made (retries
 * included; see callWeight in lib/sources/openMeteo.ts). Days are UTC.
 *
 * - The daily observations job emails when yesterday's total or today's so far is over 8,000.
 * - While today's total is over 8,000, the short-range job skips its Open-Meteo requests every other
 *   hour (odd UTC hours); the blend still runs on the latest data.
 */
import { and, gte, like, lt, sql } from 'drizzle-orm';
import { db } from './db/client';
import { ingestRuns } from './db/schema';
import type { Problem } from './alerts';

export const OPEN_METEO_DAILY_LIMIT = 10_000;
export const OPEN_METEO_WARN_AT = 8_000;
export const BUDGET_KEY = 'open-meteo-budget';

const DAY_MS = 86_400_000;
const utcDayStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

/** Over budget today and an odd UTC hour: skip this hour's short-range requests. */
export function shouldSkipShortRange(callsToday: number, now: Date): boolean {
  return callsToday > OPEN_METEO_WARN_AT && now.getUTCHours() % 2 === 1;
}

export interface DayUsage {
  day: string; // YYYY-MM-DD, UTC
  total: number;
  bySource: { source: string; model: string | null; calls: number; runs: number }[];
}

/** A budget problem when yesterday's total or today's so far is over the warning level. */
export function budgetProblem(yesterday: DayUsage, today: DayUsage): Problem | null {
  const over = [yesterday, today].filter((d) => d.total > OPEN_METEO_WARN_AT);
  if (over.length === 0) return null;
  const worst = over.reduce((a, b) => (b.total > a.total ? b : a));
  const line = (d: DayUsage, label: string) =>
    `${label} (${d.day} UTC): ${fmt(d.total)} calls of ${fmt(OPEN_METEO_DAILY_LIMIT)} (warning above ${fmt(OPEN_METEO_WARN_AT)})`;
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
      today.total > OPEN_METEO_WARN_AT
        ? 'The short-range job is skipping odd UTC hours until the day ends.'
        : 'The short-range job will skip odd UTC hours if today goes over too.',
    ],
  };
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/** Open-Meteo calls (open-meteo and open-meteo-ensemble runs) started on `day`'s UTC date. */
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
  return { day: from.toISOString().slice(0, 10), total: bySource.reduce((a, r) => a + r.calls, 0), bySource };
}

/** For the daily job's alerts: yesterday's full day and today so far. */
export async function checkOpenMeteoBudget(now: Date): Promise<Problem | null> {
  const [yesterday, today] = await Promise.all([openMeteoUsage(new Date(now.getTime() - DAY_MS)), openMeteoUsage(now)]);
  return budgetProblem(yesterday, today);
}
