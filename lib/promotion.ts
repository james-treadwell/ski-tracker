/**
 * Nightly tier promotion: which resorts the scheduled jobs forecast (tracked), from the last 14 UTC
 * days of resort page views (resort_views, counted by POST /api/resorts/[slug]/refresh).
 *
 * - A tracked resort that isn't one of the 20 seed resorts and had no views is demoted to on-demand.
 * - Then on-demand resorts with views are promoted, most viewed first, while the scheduled jobs'
 *   projected Open-Meteo use (tracked resorts × SCHEDULED_CALLS_PER_RESORT) stays within the
 *   scheduled share (8,000 calls/day, lib/budget.ts).
 *
 * The job (app/api/jobs/promotions) stores every plan in promotion_plans and applies it only when
 * TIER_PROMOTION_MODE=apply. scripts/plan-promotions.ts prints tonight's plan without writing.
 */
import { desc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import { revalidateTag } from 'next/cache';
import seedResorts from '../data/resorts.json';
import { openMeteoUsage, roundUpCalls, SHARES } from './budget';
import { db } from './db/client';
import { elevationBand, promotionPlans, resorts, resortTier, resortViews } from './db/schema';
import { BLEND_ENSEMBLES } from './jobs/blend';
import { ENSEMBLE_HORIZON, GLOBAL_RUNS, SHORT_RANGE_RUNS } from './jobs/ingest';
import { upsertForecastPoints } from './on-demand';
import { FORECAST_TAG } from './queries';
import { ensembleCallWeight, forecastCallWeight, type ForecastModel, type Horizon } from './sources/openMeteo';

const DAY_MS = 86_400_000;
/**
 * A resort is demoted only after this many full days without a view. Views are counted by UTC day, so
 * the window is the VIEW_WINDOW_DAYS days before today plus today so far.
 */
export const VIEW_WINDOW_DAYS = 14;
/** How many of the most viewed on-demand resorts that didn't fit a plan lists. */
const LEFT_OUT_SHOWN = 10;

/** The hand-picked resorts in data/resorts.json (each entry's id is its slug). Always tracked. */
export const SEED_SLUGS: ReadonlySet<string> = new Set(seedResorts.map((r) => r.id));

// ---------------------------------------------------------------------------
// What a tracked resort costs
// ---------------------------------------------------------------------------

/** Runs a day of each scheduled Open-Meteo job, from its vercel.json schedule (checked in promotion.test.ts). */
export const SCHEDULED_RUNS_PER_DAY = { 'short-range': 24, global: 4, ensemble: 4 } as const;

/** Deterministic runs fetch every band's point; the ensembles the mid point only. */
const POINTS_PER_RESORT = elevationBand.enumValues.length;
const forecastRunsCalls = (runs: readonly [ForecastModel, Horizon][]) =>
  runs.reduce((sum, [model, horizon]) => sum + forecastCallWeight([model], horizon, POINTS_PER_RESORT), 0);

/**
 * Open-Meteo calls a day one tracked resort costs the scheduled jobs: short-range 24 × 7.5 (HRRR 1.5
 * and NBM 1.0, 48 h, 3 points) + global 4 × 19.2 (GFS 1.5, ECMWF 1.0, ICON 1.5, GEM 1.4, NBM 1.0, 3
 * points) + ensemble 4 × 10.3 (51 + 31 + 21 members at 1 point) = 298. Each model's weight is the
 * fields it provides over 10 (forecastCallWeight).
 */
export const SCHEDULED_CALLS_PER_RESORT = roundUpCalls(
  SCHEDULED_RUNS_PER_DAY['short-range'] * forecastRunsCalls(SHORT_RANGE_RUNS) +
    SCHEDULED_RUNS_PER_DAY.global * forecastRunsCalls(GLOBAL_RUNS) +
    SCHEDULED_RUNS_PER_DAY.ensemble * BLEND_ENSEMBLES.reduce((sum, m) => sum + ensembleCallWeight(m, ENSEMBLE_HORIZON, 1), 0),
);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Tier = (typeof resortTier.enumValues)[number];

export interface TierCandidate {
  id: number;
  slug: string;
  name: string;
  tier: Tier;
  /** In SEED_SLUGS: never demoted. */
  seed: boolean;
  /** Page views from viewWindowStart(now) through today. */
  views: number;
  /** The last UTC day with a view (YYYY-MM-DD), any time; null if never viewed. */
  lastViewed: string | null;
}

type Listed = { slug: string; name: string };

export interface TierPlan {
  /** UTC day planned for (YYYY-MM-DD). */
  day: string;
  dryRun: boolean;
  /** Scheduled calls/day the tracked resorts may project to. */
  target: number;
  perResortCalls: number;
  trackedBefore: number;
  projectedBefore: number;
  /** Yesterday's scheduled Open-Meteo calls (ingest_runs), to check the projection against. */
  measuredYesterday: number | null;
  demotions: (Listed & { lastViewed: string | null })[];
  promotions: (Listed & { views: number })[];
  trackedAfter: number;
  projectedAfter: number;
  /** The most viewed on-demand resorts that didn't fit, up to 10. */
  leftOut: (Listed & { views: number })[];
}

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The first UTC day whose views count on `now`: the window is that day through today. Starting
 * VIEW_WINDOW_DAYS whole days back means a resort with no views in it went unviewed for at least that
 * long, whatever time of day the job runs.
 */
export const viewWindowStart = (now: Date) => utcDay(new Date(now.getTime() - VIEW_WINDOW_DAYS * DAY_MS));

/** Most views first, then most recently viewed, then A–Z by slug. */
const byDemand = (a: TierCandidate, b: TierCandidate) =>
  b.views - a.views || (b.lastViewed ?? '').localeCompare(a.lastViewed ?? '') || a.slug.localeCompare(b.slug);

const calls = (n: number) => Math.round(n * 100) / 100;

/** Which resorts change tier tonight; see the module comment for the rules. */
export function planTiers(
  candidates: readonly TierCandidate[],
  opts: { now: Date; target?: number; perResortCalls: number; measuredYesterday: number | null; dryRun: boolean },
): TierPlan {
  const { now, target = SHARES.scheduled, perResortCalls, measuredYesterday, dryRun } = opts;
  const tracked = candidates.filter((c) => c.tier === 'tracked');
  const demoted = tracked.filter((c) => !c.seed && c.views === 0).sort((a, b) => a.slug.localeCompare(b.slug));

  let trackedAfter = tracked.length - demoted.length;
  const wanted = candidates.filter((c) => c.tier === 'on_demand' && c.views > 0).sort(byDemand);
  const promoted: TierCandidate[] = [];
  for (const c of wanted) {
    if ((trackedAfter + 1) * perResortCalls > target) break;
    promoted.push(c);
    trackedAfter++;
  }

  const listed = ({ slug, name, views }: TierCandidate) => ({ slug, name, views });
  return {
    day: utcDay(now),
    dryRun,
    target,
    perResortCalls,
    trackedBefore: tracked.length,
    projectedBefore: calls(tracked.length * perResortCalls),
    measuredYesterday,
    demotions: demoted.map(({ slug, name, lastViewed }) => ({ slug, name, lastViewed })),
    promotions: promoted.map(listed),
    trackedAfter,
    projectedAfter: calls(trackedAfter * perResortCalls),
    leftOut: wanted.slice(promoted.length, promoted.length + LEFT_OUT_SHOWN).map(listed),
  };
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/** Tracked resorts, and on-demand resorts viewed in the window: everything a plan can move. */
export async function loadTierCandidates(now: Date): Promise<TierCandidate[]> {
  const v = db
    .select({
      resortId: resortViews.resortId,
      views: sql<number>`coalesce(sum(${resortViews.views}) FILTER (WHERE ${resortViews.day} >= ${viewWindowStart(now)}), 0)::int`.as('views'),
      lastViewed: sql<string | null>`max(${resortViews.day}) FILTER (WHERE ${resortViews.views} > 0)`.as('last_viewed'),
    })
    .from(resortViews)
    .groupBy(resortViews.resortId)
    .as('v');
  const rows = await db
    .select({
      id: resorts.id,
      slug: resorts.slug,
      name: resorts.name,
      tier: resorts.tier,
      views: sql<number>`coalesce(${v.views}, 0)`.mapWith(Number),
      lastViewed: sql<string | null>`${v.lastViewed}::text`,
    })
    .from(resorts)
    .leftJoin(v, eq(v.resortId, resorts.id))
    .where(or(eq(resorts.tier, 'tracked'), gt(v.views, 0)));
  return rows.map((r) => ({ ...r, seed: SEED_SLUGS.has(r.slug) }));
}

/**
 * Set the plan's tiers and give promoted resorts their forecast points, in one transaction. Running
 * it again changes nothing.
 */
export async function applyTierPlan(plan: TierPlan): Promise<void> {
  const demote = plan.demotions.map((d) => d.slug);
  const promote = plan.promotions.map((p) => p.slug);
  const promoted = promote.length
    ? await db
        .select({ id: resorts.id, lat: resorts.lat, lon: resorts.lon, baseElevM: resorts.baseElevM, summitElevM: resorts.summitElevM })
        .from(resorts)
        .where(inArray(resorts.slug, promote))
    : [];
  const statements = [
    ...(demote.length ? [db.update(resorts).set({ tier: 'on_demand' }).where(inArray(resorts.slug, demote))] : []),
    ...(promote.length
      ? [db.update(resorts).set({ tier: 'tracked' }).where(inArray(resorts.slug, promote)), upsertForecastPoints(promoted)]
      : []),
  ];
  const [first, ...rest] = statements;
  // neon-http runs a batch as one transaction.
  if (first) await db.batch([first, ...rest]);
}

/** Tonight's plan from the database as it is; writes nothing. */
export async function planPromotions(now: Date, dryRun: boolean): Promise<TierPlan> {
  const [candidates, yesterday] = await Promise.all([loadTierCandidates(now), openMeteoUsage(new Date(now.getTime() - DAY_MS))]);
  return planTiers(candidates, { now, perResortCalls: SCHEDULED_CALLS_PER_RESORT, measuredYesterday: yesterday.scheduled, dryRun });
}

/**
 * The nightly job: plan, apply only when TIER_PROMOTION_MODE is "apply" (anything else is a dry
 * run), and store the plan.
 */
export async function runPromotions(now: Date): Promise<TierPlan> {
  const dryRun = process.env.TIER_PROMOTION_MODE !== 'apply';
  const plan = await planPromotions(now, dryRun);
  if (!dryRun && (plan.promotions.length > 0 || plan.demotions.length > 0)) {
    await applyTierPlan(plan);
    // The home page and lists show tracked resorts only.
    revalidateTag(FORECAST_TAG, { expire: 0 });
  }
  await db.insert(promotionPlans).values({ applied: !dryRun, plan });
  return plan;
}

/** For /admin: the latest stored plans, newest first. */
export async function getRecentPromotionPlans(limit = 3) {
  return db.select().from(promotionPlans).orderBy(desc(promotionPlans.id)).limit(limit);
}
