/**
 * Seed resorts, their base/mid/summit forecast points, NWS grid info and nearby SNOTEL stations.
 *
 *   npm run seed   (= npx tsx --env-file=.env.local scripts/seed-resorts.ts)
 *
 * Idempotent: resorts upsert on slug, points on (resort_id, band), stations on triplet,
 * and each resort's station links are replaced on every run.
 */
import { eq, sql } from 'drizzle-orm';
import { db } from '../lib/db/client';
import { forecastPoints, resorts, resortStations, snotelStations } from '../lib/db/schema';
import { fetchNwsPoint } from '../lib/geo/nws';
import { fetchSnotelStations, nearestStations } from '../lib/geo/snotel';
import { loadTrackedResorts } from './tracked-resorts';

const MAX_STATION_KM = 30;
const MAX_STATIONS = 3;

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const input = await loadTrackedResorts();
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
      const links = nearestStations(
        { lat: r.latitude, lon: r.longitude, midElevM: r.mid_elevation_m },
        stations,
        { maxKm: MAX_STATION_KM, maxStations: MAX_STATIONS },
      );

      const values = {
        slug: r.id,
        name: r.name,
        lat: r.latitude,
        lon: r.longitude,
        baseElevM: r.base_elevation_m,
        summitElevM: r.summit_elevation_m,
        timezone: nws.timeZone,
        region: r.state,
        state: r.state,
        tier: 'tracked' as const,
        source: 'openskimap',
        sourceId: r.openskimap_id,
        nwsOffice: nws.office,
        nwsGridX: nws.gridX,
        nwsGridY: nws.gridY,
        // A 30 km search can't say there's nothing within 50 km, so a resort with no link stays unset.
        snotelStatus: links.length ? ('linked' as const) : null,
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
      console.log(`✓ ${r.id.padEnd(16)} ${nws.office} ${nws.gridX},${nws.gridY}  | ${stationSummary}`);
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
