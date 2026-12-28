/**
 * One forecast point's next 24 hourly blended rows with every weather column, from computeBlend.
 * Read-only.
 *
 *   npm run weather:rows -- --point 42
 *   npm run weather:rows -- --point vail:summit
 */
import { parseArgs } from 'node:util';
import { and, eq } from 'drizzle-orm';
import { db } from '../lib/db/client';
import { elevationBand, forecastPoints, resorts } from '../lib/db/schema';
import { computeBlend } from '../lib/jobs/blend';

const ROWS = 24;

async function findPoint(arg: string) {
  let where;
  if (/^\d+$/.test(arg)) {
    where = eq(forecastPoints.id, Number(arg));
  } else {
    const [slug, band] = arg.split(':');
    const bands: readonly string[] = elevationBand.enumValues;
    if (!slug || !bands.includes(band)) throw new Error(`--point must be an id or slug:${bands.join('|')}, got ${arg}`);
    where = and(eq(resorts.slug, slug), eq(forecastPoints.band, band as (typeof elevationBand.enumValues)[number]));
  }
  const [point] = await db
    .select({ id: forecastPoints.id, band: forecastPoints.band, elevM: forecastPoints.elevM, resortId: resorts.id, slug: resorts.slug, tier: resorts.tier })
    .from(forecastPoints)
    .innerJoin(resorts, eq(resorts.id, forecastPoints.resortId))
    .where(where);
  if (!point) throw new Error(`no forecast point ${arg}`);
  return point;
}

async function main() {
  const { values: args } = parseArgs({ options: { point: { type: 'string' } } });
  if (!args.point) throw new Error('--point <id | slug:band> is required');
  const point = await findPoint(args.point);

  const { rows } = await computeBlend(
    point.tier === 'tracked' ? { tier: 'tracked', resortId: point.resortId } : { tier: 'on_demand', resortId: point.resortId },
  );
  const hourly = rows.filter((r) => r.pointId === point.id && r.period === 'hourly').slice(0, ROWS);
  console.log(`${point.slug} ${point.band} (point ${point.id}, ${point.elevM} m, ${point.tier}): ${hourly.length} hourly rows`);
  console.table(
    hourly.map((r) => ({
      hourEnding: r.validEnd.toISOString().slice(0, 16) + 'Z',
      snowCm: r.snowP50Cm,
      tempC: r.tempC,
      windKph: r.windKph,
      gustKph: r.gustKph,
      windDirDeg: r.windDirDeg,
      rhPct: r.rhPct,
      cloudPct: r.cloudPct,
      weatherCode: r.weatherCode,
    })),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
