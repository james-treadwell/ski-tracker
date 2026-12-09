/**
 * Shared plumbing for app/api/jobs/* routes: CRON_SECRET auth, one ingest_runs row per run, and
 * the JSON response.
 *
 * A job may perform several runs (one per model): forecast_hourly rows point at a run, and the run
 * row is what says which model produced them.
 */
import { timingSafeEqual } from 'node:crypto';
import { and, eq, lt, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { ingestRuns } from '../db/schema';
import { type AlertCheck, checkAlerts } from '../alerts';

/** Runs still "running" after this were killed (e.g. hit maxDuration) and are marked as errors. */
const STALE_RUN_MINUTES = 10;
const MAX_ERROR_LENGTH = 2000;

/** True when the request carries `Authorization: Bearer <CRON_SECRET>`. Always false if unset. */
export function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get('authorization') ?? '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface RunContext {
  runId: number;
  /** Count upstream API calls (fractional Open-Meteo weights are fine). Stored rounded up. */
  addCalls(n: number): void;
}

export interface RunSummary {
  runId: number;
  source: string;
  model: string | null;
  initTime: string | null;
  status: 'ok' | 'error';
  callsUsed: number;
  rows: number;
  durationMs: number;
  error?: string;
}

/**
 * Insert an ingest_runs row with status "running", do the work, then mark it "ok" or "error" with
 * finished_at and calls_used. Errors are recorded and returned, not thrown, so one failing model
 * doesn't stop the others.
 */
export async function trackRun(
  meta: { source: string; model?: string | null; initTime?: Date | null },
  work: (ctx: RunContext) => Promise<{ rows: number }>,
): Promise<RunSummary> {
  const started = Date.now();
  const [{ id: runId }] = await db
    .insert(ingestRuns)
    .values({ source: meta.source, model: meta.model ?? null, initTime: meta.initTime ?? null, status: 'running' })
    .returning({ id: ingestRuns.id });

  let calls = 0;
  const ctx: RunContext = { runId, addCalls: (n) => void (calls += n) };
  let status: RunSummary['status'] = 'ok';
  let rows = 0;
  let error: string | undefined;
  try {
    ({ rows } = await work(ctx));
  } catch (err) {
    status = 'error';
    error = (err instanceof Error ? err.message : String(err)).slice(0, MAX_ERROR_LENGTH);
    console.error(`[ingest ${meta.source}${meta.model ? `/${meta.model}` : ''} run ${runId}]`, err);
  }

  // Round off float noise first: 20 × 3.1 sums to 62.000000000000014, which would ceil to 63.
  const callsUsed = Math.ceil(Math.round(calls * 1e6) / 1e6);
  await db
    .update(ingestRuns)
    .set({ status, error: error ?? null, callsUsed, finishedAt: new Date() })
    .where(eq(ingestRuns.id, runId));

  return {
    runId,
    source: meta.source,
    model: meta.model ?? null,
    initTime: meta.initTime?.toISOString() ?? null,
    status,
    callsUsed,
    rows,
    durationMs: Date.now() - started,
    ...(error && { error }),
  };
}

/** Mark runs that never finished (function killed mid-run) as errors so health checks see them. */
export async function reapStaleRuns(): Promise<void> {
  await db
    .update(ingestRuns)
    .set({ status: 'error', error: `still running after ${STALE_RUN_MINUTES} min; presumed killed`, finishedAt: new Date() })
    .where(
      and(
        eq(ingestRuns.status, 'running'),
        lt(ingestRuns.startedAt, sql`now() - make_interval(mins => ${STALE_RUN_MINUTES})`),
      ),
    );
}

/**
 * Wrap a job: 401 unless authorized, reap stale runs, run the job, check alerts (failed runs, a
 * crash, a stale blend, plus any route-specific `checks`), and respond with its run summaries (500
 * if any run failed, so cron monitoring flags it). A crash is alerted on and then rethrown.
 */
export async function handleJob(
  req: Request,
  name: string,
  job: () => Promise<RunSummary[]>,
  checks: readonly AlertCheck[] = [],
): Promise<Response> {
  if (!isAuthorized(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const started = Date.now();
  let runs: RunSummary[];
  try {
    await reapStaleRuns();
    runs = await job();
  } catch (err) {
    await checkAlerts(name, [], err, checks);
    throw err;
  }
  const alerts = await checkAlerts(name, runs, undefined, checks);
  const ok = runs.every((r) => r.status === 'ok');
  return Response.json(
    { job: name, ok, durationMs: Date.now() - started, runs, alertsSent: alerts.map((a) => a.kind) },
    { status: ok ? 200 : 500 },
  );
}

/** Map with at most `limit` promises in flight; results keep input order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Insert in chunks to stay under Postgres' 65,535 bind-parameter limit. */
export async function insertChunked<T>(rows: T[], chunkSize: number, insert: (chunk: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < rows.length; i += chunkSize) await insert(rows.slice(i, i + chunkSize));
}
