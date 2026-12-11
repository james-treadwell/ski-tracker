/**
 * Load every operating US downhill ski area from OpenSkiMap into resorts.
 *
 *   npm run import:ski-areas                                   (= npx tsx --env-file=.env.local scripts/import-ski-areas.ts)
 *   npm run import:ski-areas -- --file ski_areas.geojson       read a downloaded copy instead of fetching
 *   npm run import:ski-areas -- --dry-run                      parse, filter and allocate slugs; no database access
 *
 * Tracked resorts (data/resorts.json) only get their OpenSkiMap link: source, source_id and state.
 * Every other area is upserted as an on-demand resort on (source, source_id), and a row is only
 * written when one of its values changed, so a second run on the same file changes nothing. Slugs
 * never change once stored. A resort whose coordinates change loses its NWS grid and SNOTEL status,
 * for npm run enrich:resorts to look up again. Nothing is deleted: an area missing from a later file stays.
 */
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import tzLookup from '@photostructure/tz-lookup';
import { and, eq, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { isTracked, resorts } from '../lib/db/schema';
import { allocateSlugs, slugify } from '../lib/slugs';
import { FILTER_REASONS, parseSkiAreas, SKI_AREAS_URL, type SkiArea } from '../lib/sources/openSkiMap';
import { loadTrackedResorts, type TrackedResort } from './tracked-resorts';

const SOURCE = 'openskimap';
const USER_AGENT = 'snowcast/0.1 (ski area import)';
const UPSERT_CHUNK = 200;

async function readSkiAreas(file: string | undefined): Promise<unknown> {
  if (file) return JSON.parse(await readFile(file, 'utf8'));
  const res = await fetch(SKI_AREAS_URL, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} from ${SKI_AREAS_URL}`);
  return res.json();
}

/** Stored slugs, with the OpenSkiMap id of rows that have one. */
type SlugOwner = { slug: string; sourceId: string | null };

function slugOwnersFromTracked(tracked: TrackedResort[]): SlugOwner[] {
  return tracked.map((r) => ({ slug: r.id, sourceId: r.openskimap_id }));
}

function toRow(area: SkiArea, slug: string) {
  return {
    slug,
    name: area.name,
    lat: area.lat,
    lon: area.lon,
    baseElevM: area.baseElevM,
    summitElevM: area.summitElevM,
    timezone: tzLookup(area.lat, area.lon),
    region: area.state,
    state: area.state,
    tier: 'on_demand' as const,
    source: SOURCE,
    sourceId: area.sourceId,
  };
}

/** In an upsert's update: the column's stored value, or null if the incoming row moved the resort. */
function unlessMoved(column: AnyPgColumn) {
  return sql`CASE WHEN (${resorts.lat}, ${resorts.lon}) IS DISTINCT FROM (excluded.lat, excluded.lon) THEN NULL ELSE ${column} END`;
}

async function main() {
  const { values: args } = parseArgs({
    options: { file: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
  });

  const { areas, filtered } = parseSkiAreas(await readSkiAreas(args.file));
  const tracked = await loadTrackedResorts();
  const trackedIds = new Set(tracked.map((r) => r.openskimap_id));
  const onDemand = areas.filter((a) => !trackedIds.has(a.sourceId));

  const read = areas.length + Object.values(filtered).reduce((a, b) => a + b, 0);
  console.log(`Features read: ${read}`);
  console.log(`Filtered: ${FILTER_REASONS.map((r) => `${r} ${filtered[r]}`).join(', ')}`);
  console.log(`Kept: ${areas.length} (${areas.length - onDemand.length} tracked, ${onDemand.length} on demand)`);
  const keptIds = new Set(areas.map((a) => a.sourceId));
  for (const r of tracked.filter((t) => !keptIds.has(t.openskimap_id))) {
    console.warn(`  ⚠ tracked ${r.id}: OpenSkiMap area ${r.openskimap_id} is not among the kept areas`);
  }

  if (args['dry-run']) {
    const slugs = allocateSlugs(onDemand, slugOwnersFromTracked(tracked));
    const rows = onDemand.map((a) => toRow(a, slugs.get(a.sourceId)!)); // also proves every timezone resolves
    const suffixed = rows.filter((r) => r.slug !== slugify(r.name)).length;
    console.log(`Dry run, no database access. Slugs allocated against data/resorts.json only.`);
    console.log(`Would link ${tracked.length} tracked resorts and upsert ${rows.length} on-demand resorts.`);
    console.log(`Timezones: ${[...new Set(rows.map((r) => r.timezone))].sort().join(', ')}`);
    console.log(`Slugs with a state or id suffix: ${suffixed}`);
    return;
  }

  const { db } = await import('../lib/db/client');

  // Tracked resorts: set the OpenSkiMap link and the state from data/resorts.json, nothing else.
  const trackedSlugs = new Set(
    (await db.select({ slug: resorts.slug }).from(resorts).where(isTracked)).map((r) => r.slug),
  );
  let linked = 0;
  for (const r of tracked) {
    if (!trackedSlugs.has(r.id)) {
      console.warn(`  ⚠ tracked ${r.id}: no tracked row with this slug (run npm run seed first)`);
      continue;
    }
    const changed = await db
      .update(resorts)
      .set({ source: SOURCE, sourceId: r.openskimap_id, state: r.state })
      .where(
        and(
          eq(resorts.slug, r.id),
          isTracked,
          sql`(${resorts.source}, ${resorts.sourceId}, ${resorts.state}) IS DISTINCT FROM (${SOURCE}, ${r.openskimap_id}, ${r.state})`,
        ),
      )
      .returning({ id: resorts.id });
    linked += changed.length;
  }
  const trackedPresent = tracked.filter((r) => trackedSlugs.has(r.id)).length;
  console.log(`Tracked: ${linked} linked, ${trackedPresent - linked} unchanged`);

  // On-demand resorts: insert new areas, update changed ones; the database reports which.
  const stored = await db.select({ slug: resorts.slug, source: resorts.source, sourceId: resorts.sourceId }).from(resorts);
  const owners: SlugOwner[] = [
    ...stored.map((r) => ({ slug: r.slug, sourceId: r.source === SOURCE ? r.sourceId : null })),
    ...slugOwnersFromTracked(tracked), // reserved even before the seed has run
  ];
  const slugs = allocateSlugs(onDemand, owners);
  const rows = onDemand.map((a) => toRow(a, slugs.get(a.sourceId)!));

  let inserted = 0;
  let updated = 0;
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
    const written = await db
      .insert(resorts)
      .values(rows.slice(i, i + UPSERT_CHUNK))
      .onConflictDoUpdate({
        target: [resorts.source, resorts.sourceId],
        set: {
          name: sql`excluded.name`,
          lat: sql`excluded.lat`,
          lon: sql`excluded.lon`,
          baseElevM: sql`excluded.base_elev_m`,
          summitElevM: sql`excluded.summit_elev_m`,
          timezone: sql`excluded.timezone`,
          state: sql`excluded.state`,
          region: sql`excluded.region`,
          // A moved resort's NWS grid and SNOTEL links are stale; npm run enrich:resorts redoes them.
          nwsOffice: unlessMoved(resorts.nwsOffice),
          nwsGridX: unlessMoved(resorts.nwsGridX),
          nwsGridY: unlessMoved(resorts.nwsGridY),
          snotelStatus: unlessMoved(resorts.snotelStatus),
        },
        setWhere: and(
          eq(resorts.tier, 'on_demand'),
          sql`(${resorts.name}, ${resorts.lat}, ${resorts.lon}, ${resorts.baseElevM}, ${resorts.summitElevM}, ${resorts.timezone}, ${resorts.state}, ${resorts.region}) IS DISTINCT FROM (excluded.name, excluded.lat, excluded.lon, excluded.base_elev_m, excluded.summit_elev_m, excluded.timezone, excluded.state, excluded.region)`,
        ),
      })
      .returning({ inserted: sql<boolean>`(xmax = 0)` });
    for (const w of written) {
      if (w.inserted) inserted++;
      else updated++;
    }
  }
  console.log(`On demand: ${inserted} inserted, ${updated} updated, ${rows.length - inserted - updated} unchanged`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
