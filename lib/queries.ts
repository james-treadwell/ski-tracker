/**
 * Read queries, shared by pages (called directly from server components) and the /api/resorts routes
 * (for outside use and debugging).
 *
 * Every query is cached ('use cache') and tagged. Jobs expire the tags when the data changes:
 *   - "forecast": short-range, after each blend (hourly)
 *   - "forecast:<slug>": one resort's forecast and conditions, after an on-demand refresh of it (lib/on-demand.ts)
 *   - "conditions": observations, past snow and now, after SNOTEL (daily and hourly) and each blend (hourly)
 *   - "nws": nws, after the forecast discussions (every 3 h)
 * cacheLife is only a backstop in case a revalidation is missed.
 */
import { and, asc, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import { cacheLife, cacheTag } from 'next/cache';
import { blendPoint } from './blend/forecast';
import { STARTING_WEIGHTS, skillWeightsByBucket } from './blend/weights';
import { db } from './db/client';
import {
  avalancheDanger,
  blendedForecast,
  forecastPoints,
  modelSkill,
  nwsDiscussions,
  observations,
  resortReports,
  isTracked,
  resorts,
  resortStations,
  snotelStations,
} from './db/schema';
import { currentHourS, loadEnsemble, loadSeries } from './jobs/blend';
import { estimateNewSnow } from './observed/estimate';
import { loadEstimateInputs, loadNowInputs } from './observed/load';
import { buildNow } from './observed/now';
import { toPastSnow } from './observed/past-snow';

export const FORECAST_TAG = 'forecast';
/** One resort's forecast queries, so its refresh doesn't expire every other resort's. */
export const forecastTag = (slug: string) => `${FORECAST_TAG}:${slug}`;
export const CONDITIONS_TAG = 'conditions';
export const NWS_TAG = 'nws';

/** Days of SNOTEL history returned by getResortConditions. */
const CONDITIONS_DAYS = 14;

/** Slugs are lowercase words joined by hyphens; anything else can't match and isn't worth a cache entry. */
export const isSlug = (s: string) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s);

const BAND_ORDER = { base: 0, mid: 1, summit: 2 } as const;
const byBand = <T extends { band: keyof typeof BAND_ORDER }>(a: T, b: T) => BAND_ORDER[a.band] - BAND_ORDER[b.band];

/** Resort fields returned to readers (no internal id). */
const resortInfo = {
  slug: resorts.slug,
  name: resorts.name,
  region: resorts.region,
  lat: resorts.lat,
  lon: resorts.lon,
  baseElevM: resorts.baseElevM,
  summitElevM: resorts.summitElevM,
  timezone: resorts.timezone,
  /** tracked: refreshed by the jobs. on_demand: refreshed when its page is viewed (lib/on-demand.ts). */
  tier: resorts.tier,
};

/** blended_forecast columns a reader needs (no point id, no computed_at). */
const periodColumns = {
  period: blendedForecast.period,
  validStart: blendedForecast.validStart,
  validEnd: blendedForecast.validEnd,
  snowP10Cm: blendedForecast.snowP10Cm,
  snowP50Cm: blendedForecast.snowP50Cm,
  snowP90Cm: blendedForecast.snowP90Cm,
  sweP50Mm: blendedForecast.sweP50Mm,
  snowLevelM: blendedForecast.snowLevelM,
  confidence: blendedForecast.confidence,
  confidenceLevel: blendedForecast.confidenceLevel,
};

async function resortBySlug(slug: string) {
  const [resort] = await db
    .select({ id: resorts.id, avyCenterId: resorts.avyCenterId, avyZone: resorts.avyZone, nwsOffice: resorts.nwsOffice, info: resortInfo })
    .from(resorts)
    .where(eq(resorts.slug, slug))
    .limit(1);
  return resort ?? null;
}

async function pointsOf(resortId: number) {
  const points = await db
    .select({ id: forecastPoints.id, band: forecastPoints.band, elevM: forecastPoints.elevM })
    .from(forecastPoints)
    .where(eq(forecastPoints.resortId, resortId));
  return points.sort(byBand);
}

const latest = (dates: Date[]) => dates.reduce<Date | null>((a, d) => (a && a > d ? a : d), null);

// ---------------------------------------------------------------------------
// /api/resorts
// ---------------------------------------------------------------------------

/** Every tracked resort, A–Z, with each band's blended totals (24h … 10d) for an index page. */
export async function getResorts() {
  'use cache';
  cacheTag(FORECAST_TAG);
  cacheLife('hours');

  const rows = await db
    .select({
      resortId: resorts.id,
      resort: resortInfo,
      band: forecastPoints.band,
      elevM: forecastPoints.elevM,
      computedAt: blendedForecast.computedAt,
      total: periodColumns,
    })
    .from(resorts)
    .innerJoin(forecastPoints, eq(forecastPoints.resortId, resorts.id))
    .leftJoin(blendedForecast, and(eq(blendedForecast.pointId, forecastPoints.id), ne(blendedForecast.period, 'hourly')))
    .where(isTracked)
    .orderBy(asc(resorts.name), asc(blendedForecast.validEnd));

  type Band = { band: (typeof rows)[number]['band']; elevM: number; totals: NonNullable<(typeof rows)[number]['total']>[] };
  const out = new Map<number, { resort: (typeof rows)[number]['resort']; bands: Map<string, Band> }>();
  for (const r of rows) {
    const entry = out.get(r.resortId) ?? { resort: r.resort, bands: new Map<string, Band>() };
    out.set(r.resortId, entry);
    const band = entry.bands.get(r.band) ?? { band: r.band, elevM: r.elevM, totals: [] };
    entry.bands.set(r.band, band);
    if (r.total) band.totals.push(r.total);
  }
  return {
    computedAt: latest(rows.flatMap((r) => (r.computedAt ? [r.computedAt] : []))),
    resorts: [...out.values()].map(({ resort, bands }) => ({ ...resort, bands: [...bands.values()].sort(byBand) })),
  };
}

// ---------------------------------------------------------------------------
// Home page
// ---------------------------------------------------------------------------

/** The band a resort is ranked and headlined by. The ensemble range is computed there too. */
export const HEADLINE_BAND = 'mid' as const;
/** A "Powder" day: at least 6 in (15.24 cm) in the next 24 h at the headline band. */
export const POWDER_24H_CM = 6 * 2.54;

/**
 * Every tracked resort with its 24 h and 72 h blend per band, ranked by 72 h P50 at the headline band (most
 * snow first; resorts without a blend last, then A–Z).
 */
export async function getResortRankings() {
  'use cache';
  cacheTag(FORECAST_TAG);
  cacheLife('hours');

  const rows = await db
    .select({
      resortId: resorts.id,
      resort: resortInfo,
      band: forecastPoints.band,
      elevM: forecastPoints.elevM,
      computedAt: blendedForecast.computedAt,
      period: blendedForecast.period,
      range: { p10Cm: blendedForecast.snowP10Cm, p50Cm: blendedForecast.snowP50Cm, p90Cm: blendedForecast.snowP90Cm },
    })
    .from(resorts)
    .innerJoin(forecastPoints, eq(forecastPoints.resortId, resorts.id))
    .leftJoin(
      blendedForecast,
      and(eq(blendedForecast.pointId, forecastPoints.id), inArray(blendedForecast.period, ['24h', '72h'])),
    )
    .where(isTracked);

  type Range = { p10Cm: number; p50Cm: number; p90Cm: number };
  type Band = { band: (typeof rows)[number]['band']; elevM: number; next24h: Range | null; next72h: Range | null };
  const byResort = new Map<number, { resort: (typeof rows)[number]['resort']; bands: Map<string, Band> }>();
  for (const r of rows) {
    const entry = byResort.get(r.resortId) ?? { resort: r.resort, bands: new Map<string, Band>() };
    byResort.set(r.resortId, entry);
    const band = entry.bands.get(r.band) ?? { band: r.band, elevM: r.elevM, next24h: null, next72h: null };
    entry.bands.set(r.band, band);
    const { p10Cm, p50Cm, p90Cm } = r.range ?? {};
    if (p10Cm == null || p50Cm == null || p90Cm == null) continue;
    if (r.period === '24h') band.next24h = { p10Cm, p50Cm, p90Cm };
    if (r.period === '72h') band.next72h = { p10Cm, p50Cm, p90Cm };
  }

  const ranked = [...byResort.values()].map(({ resort, bands }) => {
    const all = [...bands.values()].sort(byBand);
    const headline = bands.get(HEADLINE_BAND) ?? null;
    return {
      ...resort,
      bands: all,
      next24h: headline?.next24h ?? null,
      next72h: headline?.next72h ?? null,
      powder: (headline?.next24h?.p50Cm ?? 0) >= POWDER_24H_CM,
    };
  });
  ranked.sort(
    (a, b) => (b.next72h?.p50Cm ?? -1) - (a.next72h?.p50Cm ?? -1) || a.name.localeCompare(b.name),
  );
  return {
    computedAt: latest(rows.flatMap((r) => (r.computedAt ? [r.computedAt] : []))),
    resorts: ranked,
  };
}

// ---------------------------------------------------------------------------
// /api/resorts/[slug]/forecast
// ---------------------------------------------------------------------------

/** One resort's blend for each band: hourly rows (72 h) and totals. Null for an unknown slug. */
export async function getResortForecast(slug: string) {
  'use cache';
  cacheTag(FORECAST_TAG, forecastTag(slug));
  cacheLife('hours');

  const resort = await resortBySlug(slug);
  if (!resort) return null;
  const points = await pointsOf(resort.id);
  const rows = points.length
    ? await db
        .select({ pointId: blendedForecast.pointId, computedAt: blendedForecast.computedAt, row: periodColumns })
        .from(blendedForecast)
        .where(inArray(blendedForecast.pointId, points.map((p) => p.id)))
        .orderBy(asc(blendedForecast.validStart), asc(blendedForecast.validEnd))
    : [];

  return {
    resort: resort.info,
    computedAt: latest(rows.map((r) => r.computedAt)),
    bands: points.map((p) => {
      const own = rows.filter((r) => r.pointId === p.id).map((r) => r.row);
      return {
        band: p.band,
        elevM: p.elevM,
        hourly: own.filter((r) => r.period === 'hourly'),
        totals: own.filter((r) => r.period !== 'hourly'),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// /api/resorts/[slug]/models
// ---------------------------------------------------------------------------

/**
 * What goes into one resort's blend: each model's own totals per band (its latest run through the same
 * snow-level and SLR rules as the blend, weight 1, no ensemble), the weights the blend uses, verification
 * scores, and the ensemble windows. Null for an unknown slug.
 */
export async function getResortModels(slug: string) {
  'use cache';
  cacheTag(FORECAST_TAG, forecastTag(slug));
  cacheLife('hours');

  const resort = await resortBySlug(slug);
  if (!resort) return null;
  const startS = currentHourS();
  const points = await pointsOf(resort.id);
  const [series, ensemble, skill] = await Promise.all([
    loadSeries(startS, { tier: resort.info.tier, resortId: resort.id }),
    loadEnsemble(startS, { tier: resort.info.tier, resortId: resort.id }),
    db
      .select({ model: modelSkill.model, leadBucket: modelSkill.leadBucket, maeMm: modelSkill.maeMm, biasMm: modelSkill.biasMm, n: modelSkill.n, windowEnd: modelSkill.windowEnd })
      .from(modelSkill)
      .where(
        and(
          eq(modelSkill.resortId, resort.id),
          eq(modelSkill.windowEnd, sql`(SELECT max(${modelSkill.windowEnd}) FROM ${modelSkill} WHERE ${modelSkill.resortId} = ${resort.id})`),
        ),
      ),
  ]);

  return {
    resort: resort.info,
    validFrom: new Date(startS * 1000),
    // What the blend uses per lead bucket: the starting weights shrunk toward model_skill (no bias ratio yet).
    weights: { source: skill.length ? 'model_skill' : 'starting', starting: STARTING_WEIGHTS, effective: skillWeightsByBucket(skill) },
    skill,
    bands: points.map((p) => ({
      band: p.band,
      elevM: p.elevM,
      models: (series.get(p.id) ?? [])
        .sort((a, b) => a.model.localeCompare(b.model))
        .map((s) => ({
          model: s.model,
          // The newest run covers the first hour; NBM's later hours can come from its older 11-day run.
          issuedAt: s.t.length ? new Date((s.t[0] - s.leadH[0] * 3600) * 1000) : null,
          hoursCovered: s.t.length,
          totals: blendPoint({ elevM: p.elevM, summit: p.band === 'summit', startS, series: [s], ensemble: [], weightFor: () => 1 })
            .filter((r) => r.period !== 'hourly')
            .map(({ period, validStart, validEnd, snowP50Cm, sweP50Mm, snowLevelM }) => ({ period, validStart, validEnd, snowCm: snowP50Cm, sweMm: sweP50Mm, snowLevelM })),
        })),
    })),
    ensemble: (ensemble.get(resort.id) ?? [])
      .sort((a, b) => a.model.localeCompare(b.model) || a.validStart - b.validStart)
      .map((w) => ({ ...w, validStart: new Date(w.validStart * 1000) })),
  };
}

// ---------------------------------------------------------------------------
// /api/resorts/[slug]/conditions
// ---------------------------------------------------------------------------

/**
 * Observed conditions: base and summit now, new snow over the past 24 h, 72 h and 7 days (lib/observed),
 * the resort's SNOTEL stations with their last 14 days, the latest resort reports, and the latest avalanche
 * danger rating for the zone covering the resort (null if none, check its date before calling it today's).
 * `now` is null for a resort without base and summit points. Null for an unknown slug.
 */
export async function getResortConditions(slug: string) {
  'use cache';
  cacheTag(CONDITIONS_TAG, forecastTag(slug));
  cacheLife('hours');

  const resort = await resortBySlug(slug);
  if (!resort) return null;
  const now = new Date();
  const since = new Date(now.getTime() - CONDITIONS_DAYS * 86_400_000).toISOString().slice(0, 10);

  const [estimateInputs, nowInputs, stations, obs, reports, avalanche] = await Promise.all([
    loadEstimateInputs([resort.id], now),
    loadNowInputs([resort.id], now),
    db
      .select({
        triplet: snotelStations.triplet,
        name: snotelStations.name,
        elevM: snotelStations.elevM,
        lat: snotelStations.lat,
        lon: snotelStations.lon,
        distanceKm: resortStations.distanceKm,
        elevDiffM: resortStations.elevDiffM,
        weight: resortStations.weight,
      })
      .from(resortStations)
      .innerJoin(snotelStations, eq(snotelStations.triplet, resortStations.triplet))
      .where(eq(resortStations.resortId, resort.id))
      .orderBy(asc(resortStations.distanceKm)),
    db
      .select({
        triplet: observations.triplet,
        day: {
          date: observations.date,
          sweMm: observations.sweMm,
          depthCm: observations.depthCm,
          precipMm: observations.precipMm,
          tminC: observations.tminC,
          tmaxC: observations.tmaxC,
        },
      })
      .from(observations)
      .innerJoin(resortStations, and(eq(resortStations.triplet, observations.triplet), eq(resortStations.resortId, resort.id)))
      .where(gte(observations.date, since))
      .orderBy(desc(observations.date)),
    db
      .select({ reportedAt: resortReports.reportedAt, new24hCm: resortReports.new24hCm, new48hCm: resortReports.new48hCm, baseDepthCm: resortReports.baseDepthCm, source: resortReports.source })
      .from(resortReports)
      .where(eq(resortReports.resortId, resort.id))
      .orderBy(desc(resortReports.reportedAt))
      .limit(5),
    resort.avyCenterId && resort.avyZone
      ? db
          .select({ centerId: avalancheDanger.avyCenterId, zone: avalancheDanger.zone, date: avalancheDanger.date, level: avalancheDanger.level })
          .from(avalancheDanger)
          .where(and(eq(avalancheDanger.avyCenterId, resort.avyCenterId), eq(avalancheDanger.zone, resort.avyZone)))
          .orderBy(desc(avalancheDanger.date))
          .limit(1)
      : Promise.resolve([]),
  ]);

  const nowInput = nowInputs.get(resort.id);
  return {
    resort: resort.info,
    now: nowInput ? buildNow(nowInput) : null,
    pastSnow: toPastSnow(estimateNewSnow(estimateInputs.get(resort.id)!)),
    stations: stations.map((s) => ({ ...s, days: obs.filter((o) => o.triplet === s.triplet).map((o) => o.day) })),
    reports,
    avalanche: avalanche.at(0) ?? null,
  };
}

// ---------------------------------------------------------------------------
// Resort page
// ---------------------------------------------------------------------------

/** Every tracked resort's slug, for generateStaticParams. */
export async function getResortSlugs() {
  'use cache';
  cacheTag(FORECAST_TAG);
  cacheLife('hours');
  return db.select({ slug: resorts.slug }).from(resorts).where(isTracked).orderBy(asc(resorts.slug));
}

/** The latest Area Forecast Discussion from the resort's NWS office, or null if there is none. */
export async function getResortDiscussion(slug: string) {
  'use cache';
  cacheTag(NWS_TAG);
  cacheLife('hours');

  const resort = await resortBySlug(slug);
  if (!resort?.nwsOffice) return null;
  const [afd] = await db
    .select({ productId: nwsDiscussions.productId, office: nwsDiscussions.office, issuedAt: nwsDiscussions.issuedAt, text: nwsDiscussions.text })
    .from(nwsDiscussions)
    .where(eq(nwsDiscussions.office, resort.nwsOffice))
    .orderBy(desc(nwsDiscussions.issuedAt))
    .limit(1);
  return afd ?? null;
}
