/**
 * Give on-demand resorts their NWS office and grid cell, and link each to its nearest SNOTEL stations.
 *
 *   npm run enrich:resorts                 (= npx tsx --env-file=.env.local scripts/enrich-resorts.ts)
 *   npm run enrich:resorts -- --dry-run    do the lookups and print the results; read the database, write nothing
 *
 * Only on-demand resorts that still need it are looked up: NWS for rows with no nws_office, SNOTEL for
 * rows with no snotel_status. A run that fails partway leaves the rest unset, so re-running retries
 * only those; a run with nothing left says so. The importer clears both for a resort that moved.
 * Tracked resorts belong to npm run seed and are never touched.
 */
import { parseArgs } from 'node:util';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../lib/db/client';
import { resorts, resortStations, snotelStations } from '../lib/db/schema';
import { fetchNwsPoint } from '../lib/geo/nws';
import { fetchSnotelStations, nearestStations } from '../lib/geo/snotel';

const MAX_STATION_KM = 50;
const MAX_STATIONS = 3;

const isOnDemand = eq(resorts.tier, 'on_demand');

async function enrichNws(dryRun: boolean) {
  const rows = await db
    .select({ id: resorts.id, slug: resorts.slug, lat: resorts.lat, lon: resorts.lon })
    .from(resorts)
    .where(and(isOnDemand, isNull(resorts.nwsOffice)))
    .orderBy(resorts.slug);
  if (rows.length) console.log(`NWS: looking up ${rows.length} resorts`);

  const failures: string[] = [];
  let found = 0;
  // fetchNwsPoint spaces its own requests, so starting them all at once still sends 5 a second.
  await Promise.all(
    rows.map(async (r) => {
      try {
        const nws = await fetchNwsPoint(r.lat, r.lon);
        if (!dryRun) {
          await db
            .update(resorts)
            .set({ nwsOffice: nws.office, nwsGridX: nws.gridX, nwsGridY: nws.gridY })
            .where(eq(resorts.id, r.id));
        }
        found++;
        console.log(`  ✓ ${r.slug.padEnd(32)} ${nws.office} ${nws.gridX},${nws.gridY}`);
      } catch (err) {
        failures.push(r.slug);
        console.error(`  ✗ ${r.slug}: ${err instanceof Error ? err.message : err}`);
      }
    }),
  );
  return { pending: rows.length, found, failures };
}

/** True once migration 0006 has added resorts.snotel_status. */
async function hasSnotelStatus() {
  const { rows } = await db.execute(
    sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'resorts' AND column_name = 'snotel_status'`,
  );
  return rows.length > 0;
}

async function enrichSnotel(dryRun: boolean) {
  const migrated = await hasSnotelStatus();
  if (!migrated && !dryRun) throw new Error('resorts.snotel_status is missing: apply migration 0006 first (npx drizzle-kit migrate)');
  if (!migrated) console.warn('⚠ resorts.snotel_status is missing (migration 0006 not applied): treating every on-demand resort as not looked up');

  const rows = await db
    .select({
      id: resorts.id,
      slug: resorts.slug,
      state: resorts.state,
      lat: resorts.lat,
      lon: resorts.lon,
      baseElevM: resorts.baseElevM,
      summitElevM: resorts.summitElevM,
    })
    .from(resorts)
    .where(migrated ? and(isOnDemand, isNull(resorts.snotelStatus)) : isOnDemand)
    .orderBy(resorts.slug);
  const counts = { linked: 0, none_within_50km: 0, not_covered: 0, stations: 0 };
  if (!rows.length) return { pending: 0, ...counts };

  // Every on-demand state, not just the pending rows' states, so a resort near a state line sees the
  // same stations whichever rows a run happens to redo.
  const states = (await db.selectDistinct({ state: resorts.state }).from(resorts).where(isOnDemand)).map((r) => r.state).sort();
  const stations = await fetchSnotelStations(states);
  const covered = new Set(stations.map((s) => s.triplet.split(':')[1]));
  console.log(`SNOTEL: ${stations.length} active stations in ${[...covered].sort().join(', ')}; looking up ${rows.length} resorts`);
  if (!dryRun && stations.length) {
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
  }
  counts.stations = stations.length;

  for (const r of rows) {
    const links = covered.has(r.state)
      ? nearestStations(
          { lat: r.lat, lon: r.lon, midElevM: Math.round((r.baseElevM + r.summitElevM) / 2) },
          stations,
          { maxKm: MAX_STATION_KM, maxStations: MAX_STATIONS },
        )
      : [];
    const status = !covered.has(r.state) ? 'not_covered' : links.length ? 'linked' : 'none_within_50km';
    if (!dryRun) {
      await db.batch([
        db.delete(resortStations).where(eq(resortStations.resortId, r.id)),
        ...(links.length
          ? [db.insert(resortStations).values(links.map(({ triplet, distanceKm, elevDiffM, weight }) => ({ resortId: r.id, triplet, distanceKm, elevDiffM, weight })))]
          : []),
        db.update(resorts).set({ snotelStatus: status }).where(eq(resorts.id, r.id)),
      ]);
    }
    counts[status]++;
    const summary = links.map((l) => `${l.name} ${l.distanceKm}km`).join('; ');
    console.log(`  ${r.slug.padEnd(32)} ${r.state} ${status}${summary ? `  | ${summary}` : ''}`);
  }
  return { pending: rows.length, ...counts };
}

async function main() {
  const { values: args } = parseArgs({ options: { 'dry-run': { type: 'boolean', default: false } } });
  const dryRun = args['dry-run'];
  if (dryRun) console.log('Dry run: lookups only, nothing written.');

  const nws = await enrichNws(dryRun);
  const snotel = await enrichSnotel(dryRun);

  if (!nws.pending && !snotel.pending) {
    console.log('Nothing to do: every on-demand resort has an NWS grid and a SNOTEL status.');
    return;
  }
  const verb = dryRun ? 'would be ' : '';
  console.log(`\nNWS: ${nws.found} looked up, ${nws.failures.length} failed`);
  console.log(
    `SNOTEL: ${snotel.linked} linked, ${snotel.none_within_50km} none within ${MAX_STATION_KM} km, ` +
      `${snotel.not_covered} not covered; ${snotel.stations} stations ${verb}upserted`,
  );
  if (nws.failures.length) {
    console.error(`\nNWS failed for ${nws.failures.length} resort(s): ${nws.failures.sort().join(', ')}. Re-run to retry them.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
