/**
 * Seed resorts, their base/mid/summit forecast points, NWS grid info and nearby SNOTEL stations.
 *
 *   npm run seed   (= npx tsx --env-file=.env.local scripts/seed-resorts.ts)
 *
 * Idempotent: resorts upsert on slug, points on (resort_id, band), stations on triplet,
 * and each resort's station links are replaced on every run.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../lib/db/client';
import { forecastPoints, resorts, resortStations, snotelStations } from '../lib/db/schema';

const USER_AGENT = process.env.NWS_USER_AGENT ?? 'snowcast/0.1 (seed script)';
const MAX_STATION_KM = 30;
const MAX_STATIONS = 3;
const FT_TO_M = 0.3048;

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

const ResortInput = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  state: z.string().length(2),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  base_elevation_m: z.number(),
  mid_elevation_m: z.number(),
  summit_elevation_m: z.number(),
});
type ResortInput = z.infer<typeof ResortInput>;

async function loadResorts(): Promise<ResortInput[]> {
  const file = path.join(process.cwd(), 'data', 'resorts.json');
  return z.array(ResortInput).parse(JSON.parse(await readFile(file, 'utf8')));
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function getJson(url: string, headers: Record<string, string> = {}, attempts = 4): Promise<unknown> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, ...headers } });
      if (res.ok) return await res.json();
      const body = await res.text();
      lastErr = new Error(`${res.status} ${res.statusText} from ${url}: ${body.slice(0, 200)}`);
      if (res.status < 500 && res.status !== 429) break; // not worth retrying
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  throw lastErr;
}

/** NWS rejects/redirects coordinates with more than 4 decimals. */
const coord = (n: number) => String(Number(n.toFixed(4)));

const NwsPoint = z.object({
  properties: z.object({
    gridId: z.string(),
    gridX: z.number().int(),
    gridY: z.number().int(),
    timeZone: z.string(),
  }),
});

async function fetchNwsPoint(lat: number, lon: number) {
  const url = `https://api.weather.gov/points/${coord(lat)},${coord(lon)}`;
  const json = await getJson(url, { Accept: 'application/geo+json' });
  return NwsPoint.parse(json).properties;
}

const AwdbStation = z.object({
  stationTriplet: z.string(),
  name: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number(), // feet
});

async function fetchSnotelStations(states: string[]) {
  const params = new URLSearchParams({
    stationTriplets: states.map((s) => `*:${s}:SNTL`).join(','),
    activeOnly: 'true',
    returnForecastPointMetadata: 'false',
    returnReservoirMetadata: 'false',
    returnStationElements: 'false',
  });
  const json = await getJson(`https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/stations?${params}`);
  return z.array(AwdbStation).parse(json).map((s) => ({
    triplet: s.stationTriplet,
    name: s.name,
    lat: s.latitude,
    lon: s.longitude,
    elevM: Math.round(s.elevation * FT_TO_M),
  }));
}

// ---------------------------------------------------------------------------
// Geo
// ---------------------------------------------------------------------------

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

type Station = Awaited<ReturnType<typeof fetchSnotelStations>>[number];

/** Closest stations within range; weights are inverse-distance, normalised to sum to 1. */
function nearestStations(r: ResortInput, stations: Station[]) {
  const near = stations
    .map((s) => ({ s, km: haversineKm(r.latitude, r.longitude, s.lat, s.lon) }))
    .filter((x) => x.km <= MAX_STATION_KM)
    .sort((a, b) => a.km - b.km)
    .slice(0, MAX_STATIONS);
  const inv = near.map((x) => 1 / Math.max(x.km, 1)); // floor at 1 km so a co-located station can't take all weight
  const total = inv.reduce((a, b) => a + b, 0);
  return near.map((x, i) => ({
    triplet: x.s.triplet,
    name: x.s.name,
    distanceKm: Number(x.km.toFixed(2)),
    elevDiffM: x.s.elevM - r.mid_elevation_m, // station minus resort mid-mountain
    weight: Number((inv[i] / total).toFixed(4)),
  }));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const input = await loadResorts();
  const states = [...new Set(input.map((r) => r.state))];
  console.log(`Seeding ${input.length} resorts in ${states.join(', ')}`);

  const stations = await fetchSnotelStations(states);
  console.log(`Fetched ${stations.length} active SNOTEL stations`);
  await db
    .insert(snotelStations)
    .values(stations)
    .onConflictDoUpdate({
      target: snotelStations.triplet,
      set: {
        name: sql`excluded.name`,
        lat: sql`excluded.lat`,
        lon: sql`excluded.lon`,
        elevM: sql`excluded.elev_m`,
      },
    });

  const failures: string[] = [];

  for (const r of input) {
    try {
      const nws = await fetchNwsPoint(r.latitude, r.longitude);

      const values = {
        slug: r.id,
        name: r.name,
        lat: r.latitude,
        lon: r.longitude,
        baseElevM: r.base_elevation_m,
        summitElevM: r.summit_elevation_m,
        timezone: nws.timeZone,
        region: r.state,
        nwsOffice: nws.gridId,
        nwsGridX: nws.gridX,
        nwsGridY: nws.gridY,
      };
      const [{ id: resortId }] = await db
        .insert(resorts)
        .values(values)
        .onConflictDoUpdate({ target: resorts.slug, set: values })
        .returning({ id: resorts.id });

      // Same coordinates for all three bands for the MVP; elevation drives Open-Meteo downscaling.
      const bands = [
        { band: 'base', elevM: r.base_elevation_m },
        { band: 'mid', elevM: r.mid_elevation_m },
        { band: 'summit', elevM: r.summit_elevation_m },
      ] as const;
      await db
        .insert(forecastPoints)
        .values(bands.map((b) => ({ resortId, band: b.band, lat: r.latitude, lon: r.longitude, elevM: b.elevM })))
        .onConflictDoUpdate({
          target: [forecastPoints.resortId, forecastPoints.band],
          set: { lat: sql`excluded.lat`, lon: sql`excluded.lon`, elevM: sql`excluded.elev_m` },
        });

      const links = nearestStations(r, stations);
      const del = db.delete(resortStations).where(eq(resortStations.resortId, resortId));
      if (links.length) {
        await db.batch([
          del,
          db.insert(resortStations).values(
            links.map(({ name: _name, ...l }) => ({ resortId, ...l })),
          ),
        ]);
      } else {
        await del;
      }

      const stationSummary = links.length
        ? links.map((l) => `${l.name} ${l.distanceKm}km`).join('; ')
        : `none within ${MAX_STATION_KM}km`;
      console.log(`✓ ${r.id.padEnd(16)} ${nws.gridId} ${nws.gridX},${nws.gridY}  | ${stationSummary}`);
      if (!links.length) console.warn(`  ⚠ ${r.id}: no SNOTEL station within ${MAX_STATION_KM} km`);
    } catch (err) {
      failures.push(r.id);
      console.error(`✗ ${r.id}:`, err instanceof Error ? err.message : err);
    }
  }

  if (failures.length) {
    console.error(`\n${failures.length} resort(s) failed: ${failures.join(', ')} — re-run to retry.`);
    process.exit(1);
  }
  console.log('\nDone.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
