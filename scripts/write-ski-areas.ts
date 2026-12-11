/**
 * The database half of scripts/import-ski-areas.ts: links tracked resorts to their OpenSkiMap areas and
 * upserts every other area as an on-demand resort. Takes the database as a parameter so it can run
 * against any Postgres.
 */
import tzLookup from '@photostructure/tz-lookup';
import { and, eq, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from '../lib/db/schema';
import { isTracked, resorts } from '../lib/db/schema';
import { allocateSlugs } from '../lib/slugs';
import type { SkiArea } from '../lib/sources/openSkiMap';
import type { TrackedResort } from './tracked-resorts';

const SOURCE = 'openskimap';
const UPSERT_CHUNK = 200;

/** Stored slugs, with the OpenSkiMap id of rows that have one. */
export type SlugOwner = { slug: string; sourceId: string | null };

export function slugOwnersFromTracked(tracked: TrackedResort[]): SlugOwner[] {
  return tracked.map((r) => ({ slug: r.id, sourceId: r.openskimap_id }));
}

export function toRow(area: SkiArea, slug: string) {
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
    aliases: area.aliases,
  };
}

/** In an upsert's update: the column's stored value, or null if the incoming row moved the resort. */
function unlessMoved(column: AnyPgColumn) {
  return sql`CASE WHEN (${resorts.lat}, ${resorts.lon}) IS DISTINCT FROM (excluded.lat, excluded.lon) THEN NULL ELSE ${column} END`;
}

export interface WriteCounts {
  /** data/resorts.json entries with no tracked row of that slug. */
  trackedMissing: string[];
  trackedLinked: number;
  trackedUnchanged: number;
  inserted: number;
  updated: number;
  unchanged: number;
}

/**
 * Tracked resorts get their OpenSkiMap link, state and aliases, nothing else. Every other area is
 * upserted on (source, source_id), writing a row only when one of its values changed.
 */
export async function writeSkiAreas(
  db: PgDatabase<PgQueryResultHKT, typeof schema>,
  areas: SkiArea[],
  tracked: TrackedResort[],
): Promise<WriteCounts> {
  const aliasesById = new Map(areas.map((a) => [a.sourceId, a.aliases]));
  const trackedIds = new Set(tracked.map((r) => r.openskimap_id));
  const onDemand = areas.filter((a) => !trackedIds.has(a.sourceId));

  const trackedSlugs = new Set(
    (await db.select({ slug: resorts.slug }).from(resorts).where(isTracked)).map((r) => r.slug),
  );
  const trackedMissing = tracked.filter((r) => !trackedSlugs.has(r.id)).map((r) => r.id);
  let trackedLinked = 0;
  for (const r of tracked) {
    if (!trackedSlugs.has(r.id)) continue;
    // An area missing from the file keeps the aliases already stored.
    const aliases = aliasesById.get(r.openskimap_id) ?? sql`${resorts.aliases}`;
    const changed = await db
      .update(resorts)
      .set({ source: SOURCE, sourceId: r.openskimap_id, state: r.state, aliases })
      .where(
        and(
          eq(resorts.slug, r.id),
          isTracked,
          sql`(${resorts.source}, ${resorts.sourceId}, ${resorts.state}, ${resorts.aliases}) IS DISTINCT FROM (${SOURCE}, ${r.openskimap_id}, ${r.state}, ${aliases})`,
        ),
      )
      .returning({ id: resorts.id });
    trackedLinked += changed.length;
  }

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
          aliases: sql`excluded.aliases`,
          // A moved resort's NWS grid and SNOTEL links are stale; npm run enrich:resorts redoes them.
          nwsOffice: unlessMoved(resorts.nwsOffice),
          nwsGridX: unlessMoved(resorts.nwsGridX),
          nwsGridY: unlessMoved(resorts.nwsGridY),
          snotelStatus: unlessMoved(resorts.snotelStatus),
        },
        setWhere: and(
          eq(resorts.tier, 'on_demand'),
          sql`(${resorts.name}, ${resorts.lat}, ${resorts.lon}, ${resorts.baseElevM}, ${resorts.summitElevM}, ${resorts.timezone}, ${resorts.state}, ${resorts.region}, ${resorts.aliases}) IS DISTINCT FROM (excluded.name, excluded.lat, excluded.lon, excluded.base_elev_m, excluded.summit_elev_m, excluded.timezone, excluded.state, excluded.region, excluded.aliases)`,
        ),
      })
      .returning({ inserted: sql<boolean>`(xmax = 0)` });
    for (const w of written) {
      if (w.inserted) inserted++;
      else updated++;
    }
  }

  return {
    trackedMissing,
    trackedLinked,
    trackedUnchanged: tracked.length - trackedMissing.length - trackedLinked,
    inserted,
    updated,
    unchanged: rows.length - inserted - updated,
  };
}
