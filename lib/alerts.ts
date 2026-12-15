/**
 * Failure alerts by email (Resend), checked at the end of every job (lib/jobs/run.ts handleJob):
 *
 * - job:<name>   a run in this job failed, or the job crashed. Cleared by this job's next clean run.
 * - blend-stale  the newest tracked blended_forecast row is over 3 hours old. Checked and cleared by any job.
 * - extra checks a route passes in (e.g. the Open-Meteo budget, from the daily job).
 *
 * Each problem emails once when it starts, again every REMIND_H hours while it lasts, and once when it
 * clears; everything from one job run goes in a single email. alert_state remembers what's open.
 *
 * Alerting never fails a job: without RESEND_API_KEY and ALERT_EMAIL_TO it only logs, and send
 * errors are logged and retried on the next run (state is written only after a successful send).
 */
import { eq, inArray, max } from 'drizzle-orm';
import { Resend } from 'resend';
import { db } from './db/client';
import { alertState, blendedForecast, forecastPoints, isTracked, resorts } from './db/schema';
import type { RunSummary } from './jobs/run';

export const BLEND_STALE_H = 3;
export const REMIND_H = 6;
const HOUR_MS = 3_600_000;
const SEND_TIMEOUT_MS = 10_000;
const ERROR_CHARS = 500;
const DEFAULT_FROM = 'Snowcast alerts <onboarding@resend.dev>';

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

export interface Problem {
  key: string;
  /** One line, used in the subject and stored in alert_state. */
  summary: string;
  /** Details for the email body. */
  details: string[];
}

export interface OpenAlert {
  key: string;
  openedAt: Date;
  lastSentAt: Date;
  summary: string;
}

export type AlertItem =
  | { kind: 'new' | 'reminder'; problem: Problem; openedAt: Date }
  | { kind: 'resolved'; key: string; summary: string; openedAt: Date };

/** A route-specific check; its key is only opened and resolved by routes that run it. */
export interface AlertCheck {
  key: string;
  check: (now: Date) => Promise<Problem | null>;
}

export const jobKey = (job: string) => `job:${job}`;
export const BLEND_STALE_KEY = 'blend-stale';

const sourceLabel = (r: Pick<RunSummary, 'source' | 'model'>) => (r.model && r.model !== r.source ? `${r.source}/${r.model}` : r.source);

/** The job's own problem, from its run summaries (or a crash). Null when everything succeeded. */
export function jobProblem(job: string, runs: readonly RunSummary[], crash?: unknown): Problem | null {
  if (crash !== undefined) {
    const message = crash instanceof Error ? crash.message : String(crash);
    return { key: jobKey(job), summary: `${job} crashed`, details: [`The job threw before finishing: ${message.slice(0, ERROR_CHARS)}`] };
  }
  const failed = runs.filter((r) => r.status !== 'ok');
  if (failed.length === 0) return null;
  return {
    key: jobKey(job),
    summary: `${job} failed: ${failed.map(sourceLabel).join(', ')}`,
    details: failed.map((r) => `${sourceLabel(r)} (run ${r.runId}): ${(r.error ?? 'no error message').slice(0, ERROR_CHARS)}`),
  };
}

/** A blend-stale problem when the newest blend is over BLEND_STALE_H old (or there is none). */
export function blendProblem(newestBlend: Date | null, now: Date): Problem | null {
  if (newestBlend && now.getTime() - newestBlend.getTime() <= BLEND_STALE_H * HOUR_MS) return null;
  const age = newestBlend ? `${((now.getTime() - newestBlend.getTime()) / HOUR_MS).toFixed(1)} h old` : 'missing';
  return {
    key: BLEND_STALE_KEY,
    summary: `Blend is ${age}`,
    details: [
      newestBlend
        ? `The newest blended_forecast row was computed at ${newestBlend.toISOString()}. The short-range job should refresh it every hour.`
        : 'blended_forecast is empty.',
    ],
  };
}

/**
 * What to email, given the problems found now and the open alerts for the keys this check is
 * responsible for (`scope`): new problems, reminders for ones last emailed REMIND_H ago, and
 * resolutions for open alerts in scope that are no longer problems.
 */
export function decideAlerts(problems: readonly Problem[], open: readonly OpenAlert[], scope: readonly string[], now: Date): AlertItem[] {
  const openByKey = new Map(open.map((o) => [o.key, o]));
  const items: AlertItem[] = [];
  for (const problem of problems) {
    const o = openByKey.get(problem.key);
    if (!o) items.push({ kind: 'new', problem, openedAt: now });
    else if (now.getTime() - o.lastSentAt.getTime() >= REMIND_H * HOUR_MS) items.push({ kind: 'reminder', problem, openedAt: o.openedAt });
  }
  const current = new Set(problems.map((p) => p.key));
  for (const o of open) {
    if (scope.includes(o.key) && !current.has(o.key)) items.push({ kind: 'resolved', key: o.key, summary: o.summary, openedAt: o.openedAt });
  }
  return items;
}

const hoursSince = (from: Date, now: Date) => {
  const h = (now.getTime() - from.getTime()) / HOUR_MS;
  return h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`;
};

/** Subject and plain-text body for one email covering every item. */
export function composeEmail(items: readonly AlertItem[], now: Date, adminUrl: string | null): { subject: string; text: string } {
  const label = (i: AlertItem) =>
    i.kind === 'resolved' ? `Resolved: ${i.summary}` : i.kind === 'reminder' ? `Still failing: ${i.problem.summary}` : i.problem.summary;
  const subject = items.length === 1 ? `[Snowcast] ${label(items[0])}` : `[Snowcast] ${items.length} alerts: ${items.map(label).join('; ')}`;

  const sections = items.map((i) => {
    if (i.kind === 'resolved') return `RESOLVED  ${i.summary}\nOpen for ${hoursSince(i.openedAt, now)}; the latest check is clean.`;
    const head = i.kind === 'new' ? `NEW  ${i.problem.summary}` : `STILL FAILING  ${i.problem.summary} (for ${hoursSince(i.openedAt, now)})`;
    return [head, ...i.problem.details.map((d) => `- ${d}`)].join('\n');
  });
  const footer = [
    `Checked at ${now.toISOString()}.`,
    adminUrl ? `Ingest health: ${adminUrl}` : null,
    `You'll get a reminder every ${REMIND_H} h while a problem lasts, and one email when it clears.`,
  ].filter(Boolean);
  return { subject: subject.length > 200 ? `${subject.slice(0, 197)}...` : subject, text: [...sections, '', ...footer].join('\n\n') };
}

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------

/** https://<production domain>/admin on Vercel; null locally. */
function adminUrl(): string | null {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return host ? `https://${host}/admin` : null;
}

async function sendEmail(subject: string, text: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const to = process.env.ALERT_EMAIL_TO;
  if (!apiKey || !to) {
    console.error(`[alerts] not configured (RESEND_API_KEY / ALERT_EMAIL_TO); would have sent: ${subject}`);
    return false;
  }
  const send = new Resend(apiKey).emails.send({ from: process.env.ALERT_EMAIL_FROM || DEFAULT_FROM, to, subject, text });
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), SEND_TIMEOUT_MS));
  try {
    const { error } = await Promise.race([send, timeout]);
    if (error) throw new Error(`${error.name}: ${error.message}`);
    return true;
  } catch (err) {
    console.error(`[alerts] Resend failed for "${subject}":`, err);
    return false;
  }
}

/**
 * Check one finished job (or crash) and the blend's age, and email what changed. Never throws.
 * Returns the items emailed, for the job response and tests.
 */
export async function checkAlerts(
  job: string,
  runs: readonly RunSummary[],
  crash?: unknown,
  checks: readonly AlertCheck[] = [],
  now = new Date(),
): Promise<AlertItem[]> {
  try {
    // A check that throws is left out of scope, so it neither opens nor resolves its alert.
    const extra = await Promise.all(
      checks.map((c) =>
        c.check(now).then(
          (problem) => ({ key: c.key, problem, ok: true }),
          (err) => (console.error(`[alerts] check ${c.key} failed:`, err), { key: c.key, problem: null, ok: false }),
        ),
      ),
    );
    const scope = [jobKey(job), BLEND_STALE_KEY, ...extra.filter((e) => e.ok).map((e) => e.key)];
    const [[{ newest }], open] = await Promise.all([
      // Tracked resorts only: an on-demand refresh writes newer rows but says nothing about the jobs.
      db
        .select({ newest: max(blendedForecast.computedAt) })
        .from(blendedForecast)
        .innerJoin(forecastPoints, eq(forecastPoints.id, blendedForecast.pointId))
        .innerJoin(resorts, eq(resorts.id, forecastPoints.resortId))
        .where(isTracked),
      db.select().from(alertState).where(inArray(alertState.key, scope)),
    ]);
    const problems = [jobProblem(job, runs, crash), blendProblem(newest ?? null, now), ...extra.map((e) => e.problem)].filter(
      (p): p is Problem => p !== null,
    );
    for (const p of problems) console.error(`[alerts] ${p.summary}`);

    const items = decideAlerts(problems, open, scope, now);
    if (items.length === 0) return [];
    const { subject, text } = composeEmail(items, now, adminUrl());
    if (!(await sendEmail(subject, text))) return [];

    // Only after a successful send, so a failed send is retried by the next run.
    const [first, ...rest] = items.map((i) =>
      i.kind === 'resolved'
        ? db.delete(alertState).where(eq(alertState.key, i.key))
        : db
            .insert(alertState)
            .values({ key: i.problem.key, openedAt: i.openedAt, lastSentAt: now, summary: i.problem.summary })
            .onConflictDoUpdate({ target: alertState.key, set: { lastSentAt: now, summary: i.problem.summary } }),
    );
    await db.batch([first, ...rest]);
    return items;
  } catch (err) {
    console.error('[alerts] check failed:', err);
    return [];
  }
}
