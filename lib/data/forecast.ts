/**
 * Cached database reads for pages. Every read of blended data is tagged "forecast"; the short-range
 * job calls revalidateTag('forecast', { expire: 0 }) after each blend, so the next visit reads the
 * new numbers. cacheLife('hours') is only a backstop in case a revalidation is missed.
 */
import { asc, eq, inArray } from 'drizzle-orm';
import { cacheLife, cacheTag } from 'next/cache';
import { db } from '../db/client';
import { blendedForecast, forecastPoints, resorts } from '../db/schema';

export const FORECAST_TAG = 'forecast';

/** Every resort, A–Z, for the index page. */
export async function getResorts() {
  'use cache';
  cacheTag(FORECAST_TAG);
  cacheLife('hours');
  return db
    .select({ slug: resorts.slug, name: resorts.name, region: resorts.region })
    .from(resorts)
    .orderBy(asc(resorts.name));
}

/** One resort with its three bands and every blended row for each, or null for an unknown slug. */
export async function getResortForecast(slug: string) {
  'use cache';
  cacheTag(FORECAST_TAG);
  cacheLife('hours');

  const [resort] = await db.select().from(resorts).where(eq(resorts.slug, slug)).limit(1);
  if (!resort) return null;

  const points = await db
    .select({ id: forecastPoints.id, band: forecastPoints.band, elevM: forecastPoints.elevM })
    .from(forecastPoints)
    .where(eq(forecastPoints.resortId, resort.id));
  const rows = points.length
    ? await db
        .select()
        .from(blendedForecast)
        .where(inArray(blendedForecast.pointId, points.map((p) => p.id)))
        .orderBy(asc(blendedForecast.validStart))
    : [];

  return {
    resort,
    bands: points.map((p) => ({
      band: p.band,
      elevM: p.elevM,
      hourly: rows.filter((r) => r.pointId === p.id && r.period === 'hourly'),
      totals: rows.filter((r) => r.pointId === p.id && r.period !== 'hourly'),
    })),
    computedAt: rows.reduce<Date | null>((a, r) => (a && a > r.computedAt ? a : r.computedAt), null),
  };
}
