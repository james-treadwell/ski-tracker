/**
 * Load every operating US downhill ski area from OpenSkiMap into resorts.
 *
 *   npm run import:ski-areas                                   (= npx tsx --env-file=.env.local scripts/import-ski-areas.ts)
 *   npm run import:ski-areas -- --file ski_areas.geojson       read a downloaded copy instead of fetching
 *   npm run import:ski-areas -- --dry-run                      parse, filter and allocate slugs; no database access
 *
 * Tracked resorts (data/resorts.json) only get their OpenSkiMap link: source, source_id, state and aliases.
 * Every other area is upserted as an on-demand resort on (source, source_id), and a row is only
 * written when one of its values changed, so a second run on the same file changes nothing. Slugs
 * never change once stored. A resort whose coordinates change loses its NWS grid and SNOTEL status,
 * for npm run enrich:resorts to look up again. Nothing is deleted: an area missing from a later file stays.
 */
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { allocateSlugs, slugify } from '../lib/slugs';
import { FILTER_REASONS, parseSkiAreas, SKI_AREAS_URL } from '../lib/sources/openSkiMap';
import { loadTrackedResorts } from './tracked-resorts';
import { slugOwnersFromTracked, toRow, writeSkiAreas } from './write-ski-areas';

const USER_AGENT = 'snowcast/0.1 (ski area import)';

async function readSkiAreas(file: string | undefined): Promise<unknown> {
  if (file) return JSON.parse(await readFile(file, 'utf8'));
  const res = await fetch(SKI_AREAS_URL, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} from ${SKI_AREAS_URL}`);
  return res.json();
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
  const counts = await writeSkiAreas(db, areas, tracked);
  for (const slug of counts.trackedMissing) {
    console.warn(`  ⚠ tracked ${slug}: no tracked row with this slug (run npm run seed first)`);
  }
  console.log(`Tracked: ${counts.trackedLinked} linked, ${counts.trackedUnchanged} unchanged`);
  console.log(`On demand: ${counts.inserted} inserted, ${counts.updated} updated, ${counts.unchanged} unchanged`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
