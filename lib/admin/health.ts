/**
 * Ingest health for /admin: the latest ingest_runs, and per source the last success measured against
 * how often its job should succeed. Uncached: admins want the database as it is right now.
 */
import { desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { ingestRuns, isTracked, resortReports, resorts } from '../db/schema';

/** Every source/model a scheduled job records, with how often it should succeed (vercel.json). */
export const EXPECTED_SOURCES = [
  { job: 'short-range', source: 'open-meteo', model: 'hrrr', everyH: 1 },
  { job: 'short-range', source: 'open-meteo', model: 'nbm', everyH: 1 },
  { job: 'short-range', source: 'blend', model: null, everyH: 1 },
  { job: 'global', source: 'open-meteo', model: 'gfs', everyH: 6 },
  { job: 'global', source: 'open-meteo', model: 'ecmwf', everyH: 6 },
  { job: 'global', source: 'open-meteo', model: 'icon', everyH: 6 },
  { job: 'global', source: 'open-meteo', model: 'gem', everyH: 6 },
  { job: 'ensemble', source: 'open-meteo-ensemble', model: 'ecmwf_ens', everyH: 6 },
  { job: 'ensemble', source: 'open-meteo-ensemble', model: 'gefs', everyH: 6 },
  { job: 'ensemble', source: 'open-meteo-ensemble', model: 'geps', everyH: 6 },
  { job: 'nws', source: 'nws', model: 'nws', everyH: 3 },
  { job: 'nws', source: 'nws-afd', model: null, everyH: 3 },
  { job: 'observations', source: 'snotel', model: null, everyH: 24 },
  { job: 'observations', source: 'avalanche', model: null, everyH: 24 },
  { job: 'observations', source: 'rollup-daily', model: null, everyH: 24 },
  { job: 'observations', source: 'verify', model: null, everyH: 24 },
  { job: 'observations', source: 'prune-hourly', model: null, everyH: 24 },
  { job: 'observations-hourly', source: 'snotel-hourly', model: null, everyH: 1 },
  { job: 'promotions', source: 'promotions', model: null, everyH: 24 },
] as const;

/** Hobby schedules can start up to 15 minutes late; a run can take a few more. */
const GRACE_MS = 30 * 60_000;
const HOUR_MS = 3_600_000;
const LOOKBACK_DAYS = 14;

export type Health = 'ok' | 'failing' | 'stale' | 'never';

export interface SourceStatus {
  job: string;
  source: string;
  model: string | null;
  everyH: number;
  lastOk: Date | null;
  lastRun: Date | null;
  lastStatus: string | null;
  health: Health;
}

/**
 * - never: no success in the lookback window
 * - stale: the last success is older than one missed run (2 × the interval, plus grace)
 * - failing: still fresh, but the latest run errored
 * - ok: otherwise ("running" counts as ok)
 */
export function healthOf(everyH: number, lastOk: Date | null, lastStatus: string | null, now: Date): Health {
  if (!lastOk) return 'never';
  if (now.getTime() - lastOk.getTime() > 2 * everyH * HOUR_MS + GRACE_MS) return 'stale';
  if (lastStatus === 'error') return 'failing';
  return 'ok';
}

const keyOf = (source: string, model: string | null) => `${source}/${model ?? ''}`;

/** Sources no job records any more (e.g. a dropped ensemble) are hidden once they've been quiet this long. */
const OTHER_QUIET_MS = 48 * HOUR_MS;

/** One row per expected source, then any other source that ran in the last 48 h (job "other"). */
export function sourceStatuses(
  latest: readonly { source: string; model: string | null; lastOk: Date | null; lastRun: Date; lastStatus: string }[],
  now: Date,
): SourceStatus[] {
  const byKey = new Map(latest.map((l) => [keyOf(l.source, l.model), l]));
  const expected = EXPECTED_SOURCES.map((e) => {
    const l = byKey.get(keyOf(e.source, e.model));
    return {
      ...e,
      lastOk: l?.lastOk ?? null,
      lastRun: l?.lastRun ?? null,
      lastStatus: l?.lastStatus ?? null,
      health: healthOf(e.everyH, l?.lastOk ?? null, l?.lastStatus ?? null, now),
    };
  });
  const known = new Set(EXPECTED_SOURCES.map((e) => keyOf(e.source, e.model)));
  const others = latest
    .filter((l) => !known.has(keyOf(l.source, l.model)) && now.getTime() - l.lastRun.getTime() <= OTHER_QUIET_MS)
    .map((l) => ({ job: 'other', everyH: 24, ...l, health: healthOf(24, l.lastOk, l.lastStatus, now) }));
  return [...expected, ...others];
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

export async function getRecentRuns(limit = 50) {
  return db
    .select({
      id: ingestRuns.id,
      source: ingestRuns.source,
      model: ingestRuns.model,
      startedAt: ingestRuns.startedAt,
      finishedAt: ingestRuns.finishedAt,
      status: ingestRuns.status,
      error: ingestRuns.error,
      callsUsed: ingestRuns.callsUsed,
    })
    .from(ingestRuns)
    .orderBy(desc(ingestRuns.startedAt), desc(ingestRuns.id))
    .limit(limit);
}

/** Last success, last run and its status per source/model over the last 14 days. */
export async function getSourceStatuses(now = new Date()): Promise<SourceStatus[]> {
  const rows = await db
    .select({
      source: ingestRuns.source,
      model: ingestRuns.model,
      // Epoch seconds: Postgres's text form of a timestamptz isn't a format Date parses reliably.
      lastOkS: sql<number | null>`extract(epoch FROM max(${ingestRuns.startedAt}) FILTER (WHERE ${ingestRuns.status} = 'ok'))::float8`,
      lastRunS: sql<number>`extract(epoch FROM max(${ingestRuns.startedAt}))::float8`,
      lastStatus: sql<string>`(array_agg(${ingestRuns.status} ORDER BY ${ingestRuns.startedAt} DESC, ${ingestRuns.id} DESC))[1]`,
    })
    .from(ingestRuns)
    .where(sql`${ingestRuns.startedAt} > now() - make_interval(days => ${LOOKBACK_DAYS})`)
    .groupBy(ingestRuns.source, ingestRuns.model);
  return sourceStatuses(
    rows.map(({ lastOkS, lastRunS, ...r }) => ({
      ...r,
      lastOk: lastOkS == null ? null : new Date(Number(lastOkS) * 1000),
      lastRun: new Date(Number(lastRunS) * 1000),
    })),
    now,
  );
}

export async function getResortOptions() {
  return db
    .select({ id: resorts.id, name: resorts.name, timezone: resorts.timezone })
    .from(resorts)
    .where(isTracked)
    .orderBy(resorts.name);
}

export async function getRecentReports(limit = 10) {
  return db
    .select({
      id: resortReports.id,
      resort: resorts.name,
      timezone: resorts.timezone,
      reportedAt: resortReports.reportedAt,
      new24hCm: resortReports.new24hCm,
      new48hCm: resortReports.new48hCm,
      baseDepthCm: resortReports.baseDepthCm,
      source: resortReports.source,
    })
    .from(resortReports)
    .innerJoin(resorts, eq(resorts.id, resortReports.resortId))
    .orderBy(desc(resortReports.reportedAt), desc(resortReports.id))
    .limit(limit);
}
