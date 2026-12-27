/**
 * Writes lib/observed/fixtures/snotel-2026-12.json for lib/observed/estimate.test.ts: real hourly snow depth
 * for every station linked to wolf-creek, crested-butte and eldora, Dec 1–26 2026, plus the Dec 21–24
 * storm's reference at each station. Reads resort_stations (read-only) and NRCS's report generator.
 *
 *   npx tsx --env-file=.env.local scripts/build-snotel-fixtures.ts
 *
 * The reference is the rise a person reads off the station's chart: over the window, the largest
 * (3 h median depth − its lowest earlier value in the window).
 */
import { writeFileSync } from 'node:fs';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../lib/db/client';
import { resorts, resortStations } from '../lib/db/schema';
import { fetchDataTimeZones, toHourlyObservations } from '../lib/sources/snotel';

const OUT = 'lib/observed/fixtures/snotel-2026-12.json';
const RESORTS = ['wolf-creek', 'crested-butte', 'eldora'];
const FROM_DATE = '2026-12-01';
const TO_DATE = '2026-12-26';
const STORM = { name: 'Dec 21–24 2026', fromS: Date.UTC(2026, 11, 21, 20) / 1000, toS: Date.UTC(2026, 11, 24, 20) / 1000 };
const HOUR_S = 3600;

const csvUrl = (triplet: string) =>
  `https://wcc.sc.egov.usda.gov/reportGenerator/view_csv/customSingleStationReport/hourly/start_of_period/` +
  `${triplet}%7Cid=%22%22%7Cname/${FROM_DATE},${TO_DATE}/SNWD::value`;

/** Station-local "YYYY-MM-DD HH:MM" → depth in inches, null when blank. */
async function fetchDepthIn(triplet: string): Promise<Map<string, number | null>> {
  const res = await fetch(csvUrl(triplet), { headers: { 'User-Agent': 'snowcast-fixtures' } });
  if (!res.ok) throw new Error(`NRCS ${res.status} for ${triplet}`);
  const out = new Map<string, number | null>();
  for (const line of (await res.text()).split('\n')) {
    const [stamp, value] = line.trim().split(',');
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(stamp)) continue;
    out.set(stamp, value === undefined || value === '' ? null : Number(value));
  }
  if (out.size === 0) throw new Error(`NRCS returned no rows for ${triplet}`);
  return out;
}

function median3(depth: readonly (number | null)[]): (number | null)[] {
  const at = (i: number) => depth[i] ?? null;
  return depth.map((x, i) => {
    if (x === null) return null;
    const near = [at(i - 1), x, at(i + 1)].filter((v): v is number => v !== null).sort((a, b) => a - b);
    return near.length === 3 ? near[1] : (near[0] + near[near.length - 1]) / 2;
  });
}

function chartRiseCm(smoothed: readonly (number | null)[]): number {
  let lowest = Infinity;
  let rise = 0;
  for (const m of smoothed) {
    if (m === null) continue;
    lowest = Math.min(lowest, m);
    rise = Math.max(rise, m - lowest);
  }
  return Math.round(rise * 100) / 100;
}

async function main() {
  const links = await db
    .select({ slug: resorts.slug, triplet: resortStations.triplet, weight: resortStations.weight })
    .from(resortStations)
    .innerJoin(resorts, eq(resorts.id, resortStations.resortId))
    .where(inArray(resorts.slug, RESORTS));
  const triplets = [...new Set(links.map((l) => l.triplet))].sort();
  const zones = await fetchDataTimeZones(triplets);

  const stations: Record<string, { t0: number; depthCm: (number | null)[] }> = {};
  const referenceCm: Record<string, number> = {};
  for (const triplet of triplets) {
    const offset = zones.get(triplet);
    if (offset === undefined) throw new Error(`${triplet} has no dataTimeZone`);
    const rows = toHourlyObservations(triplet, offset, { SNWD: await fetchDepthIn(triplet) }, new Date(0));
    const byT = new Map(rows.map((r) => [r.observedAt.getTime() / 1000, r.depthCm]));
    const t0 = Math.min(...byT.keys());
    const t1 = Math.max(...byT.keys());
    const depthCm: (number | null)[] = [];
    for (let t = t0; t <= t1; t += HOUR_S) depthCm.push(byT.get(t) ?? null);
    stations[triplet] = { t0, depthCm };

    const smoothed = median3(depthCm);
    referenceCm[triplet] = chartRiseCm(smoothed.slice((STORM.fromS - t0) / HOUR_S, (STORM.toS - t0) / HOUR_S + 1));
  }

  const storm = {
    ...STORM,
    resorts: Object.fromEntries(
      RESORTS.map((slug) => [slug, links.filter((l) => l.slug === slug).map(({ triplet, weight }) => ({ triplet, weight }))]),
    ),
    referenceCm,
  };
  const json = `{\n  "storm": ${JSON.stringify(storm)},\n  "stations": {\n${Object.entries(stations)
    .map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
    .join(',\n')}\n  }\n}\n`;
  writeFileSync(OUT, json);
  console.log(`${OUT}: ${triplets.length} stations`);
  console.table(Object.fromEntries(triplets.map((t) => [t, { hours: stations[t].depthCm.length, referenceIn: +(referenceCm[t] / 2.54).toFixed(1) }])));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
