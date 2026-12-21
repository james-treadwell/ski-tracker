/**
 * Check blend_archive after deploy: gap-free hourly rows per point, the raw forecast_hourly prune
 * still running, and the table's size. Read-only.
 *
 *   npm run archive:check                               (last 48 h, three tracked resorts)
 *   npm run archive:check -- --hours 24 --resorts a,b   (comma-separated slugs)
 */
import { parseArgs } from 'node:util';
import { sql } from 'drizzle-orm';
import { db } from '../lib/db/client';
import { currentHourS } from '../lib/jobs/blend';
import { RAW_RETENTION_H } from '../lib/jobs/rollup';
import { expectedHours, hourRanges, missingHours } from './archive-gaps';

const WORST_SHOWN = 10;

interface Point {
  id: number;
  slug: string;
  name: string;
  band: string;
  elevM: number;
}

const iso = (s: number) => new Date(s * 1000).toISOString().slice(0, 13) + 'Z';
const ranges = (stamps: number[]) =>
  hourRanges(stamps)
    .map(([a, b]) => (a === b ? iso(a) : `${iso(a)}..${iso(b)}`))
    .join(', ');

/** The first tracked resort with no SNOTEL station, then the first two others by name. */
async function defaultSlugs(): Promise<string[]> {
  const { rows } = await db.execute(sql`
    SELECT slug, NOT EXISTS (SELECT 1 FROM resort_stations s WHERE s.resort_id = r.id) AS no_station
    FROM resorts r WHERE tier = 'tracked' ORDER BY name
  `);
  const all = rows as { slug: string; no_station: boolean }[];
  const first = all.find((r) => r.no_station) ?? all[0];
  return [first, ...all.filter((r) => r !== first).slice(0, 2)].filter(Boolean).map((r) => r.slug);
}

async function main() {
  const { values: args } = parseArgs({
    options: { hours: { type: 'string', default: '48' }, resorts: { type: 'string' } },
  });
  const hours = Number(args.hours);
  if (!Number.isInteger(hours) || hours < 1) throw new Error(`--hours must be a positive integer, got ${args.hours}`);
  const slugs = args.resorts ? args.resorts.split(',').map((s) => s.trim()).filter(Boolean) : await defaultSlugs();

  const expected = expectedHours(currentHourS(), hours);
  const from = new Date((expected[0] - 3600) * 1000).toISOString();
  const to = new Date(expected.at(-1)! * 1000).toISOString();
  console.log(`blend_archive, ${hours} hourly rows per point: ${iso(expected[0])}..${iso(expected.at(-1)!)}\n`);

  const pointRows = await db.execute(sql`
    SELECT p.id, r.slug, r.name, p.band, p.elev_m
    FROM forecast_points p JOIN resorts r ON r.id = p.resort_id
    WHERE r.tier = 'tracked' OR r.slug IN (${sql.join(slugs.length ? slugs.map((s) => sql`${s}`) : [sql`NULL`], sql`, `)})
    ORDER BY r.name, p.elev_m
  `);
  const points: Point[] = (pointRows.rows as Record<string, unknown>[]).map((r) => ({
    id: Number(r.id),
    slug: String(r.slug),
    name: String(r.name),
    band: String(r.band),
    elevM: Number(r.elev_m),
  }));

  const archived = await db.execute(sql`
    SELECT point_id, extract(epoch FROM valid_time)::float8 AS t, lead_h
    FROM blend_archive
    WHERE valid_time > ${from}::timestamptz AND valid_time <= ${to}::timestamptz
  `);
  const byPoint = new Map<number, { t: number; leadH: number }[]>();
  for (const r of archived.rows as Record<string, unknown>[]) {
    const id = Number(r.point_id);
    byPoint.set(id, [...(byPoint.get(id) ?? []), { t: Number(r.t), leadH: Number(r.lead_h) }]);
  }
  const gaps = (p: Point) => missingHours(expected, (byPoint.get(p.id) ?? []).map((a) => a.t));

  // 1. The chosen resorts, point by point.
  for (const slug of slugs) {
    const own = points.filter((p) => p.slug === slug);
    if (own.length === 0) {
      console.log(`${slug}: no forecast points\n`);
      continue;
    }
    console.log(`${own[0].name} (${slug})`);
    for (const p of own) {
      const rows = byPoint.get(p.id) ?? [];
      const missing = gaps(p);
      const leads = new Map<number, number>();
      for (const a of rows) leads.set(a.leadH, (leads.get(a.leadH) ?? 0) + 1);
      const leadText = [...leads].sort(([a], [b]) => a - b).map(([l, n]) => `${l}h:${n}`).join(' ') || 'none';
      console.log(`  ${p.band} ${p.elevM} m: ${rows.length}/${hours} rows, leads ${leadText}`);
      console.log(`    missing: ${missing.length ? `${missing.length} (${ranges(missing)})` : 'none'}`);
    }
    console.log('');
  }

  // 2. Every tracked point (and any chosen on-demand one).
  const gappy = points.map((p) => ({ p, missing: gaps(p) })).filter((g) => g.missing.length > 0);
  gappy.sort((a, b) => b.missing.length - a.missing.length);
  console.log(`All points: ${gappy.length} of ${points.length} have a gap in the window`);
  for (const { p, missing } of gappy.slice(0, WORST_SHOWN)) {
    console.log(`  ${p.slug} ${p.band}: ${missing.length} missing (${ranges(missing)})`);
  }

  // 3. The raw prune: what it would delete now, and when it last ran.
  const prune = await db.execute(sql`
    SELECT
      (SELECT count(*) FROM forecast_hourly)::float8 AS total,
      (SELECT count(*) FROM forecast_hourly WHERE run_id IN (
        SELECT id FROM ingest_runs WHERE started_at < now() - make_interval(hours => ${RAW_RETENTION_H})
      ))::float8 AS prunable,
      (SELECT extract(epoch FROM now() - min(started_at)) / 3600 FROM ingest_runs
        WHERE id IN (SELECT DISTINCT run_id FROM forecast_hourly))::float8 AS oldest_h
  `);
  const last = await db.execute(sql`
    SELECT status, started_at, finished_at, error FROM ingest_runs
    WHERE source = 'prune-hourly' ORDER BY started_at DESC LIMIT 1
  `);
  const pr = prune.rows[0] as Record<string, unknown>;
  const lr = last.rows[0] as Record<string, unknown> | undefined;
  console.log(`\nforecast_hourly: ${Number(pr.total).toLocaleString('en-US')} rows`);
  console.log(`  from runs started over ${RAW_RETENTION_H} h ago (next prune deletes): ${Number(pr.prunable).toLocaleString('en-US')}`);
  console.log(`  oldest run with rows: ${pr.oldest_h === null ? 'none' : `${Number(pr.oldest_h).toFixed(1)} h ago`}`);
  console.log(
    `  last prune-hourly run: ${lr ? `${lr.status}, started ${new Date(String(lr.started_at)).toISOString()}${lr.error ? `, ${lr.error}` : ''}` : 'none'}`,
  );

  // 4. Size.
  const size = await db.execute(sql`
    SELECT pg_total_relation_size('blend_archive')::float8 AS bytes,
      pg_size_pretty(pg_total_relation_size('blend_archive')) AS pretty,
      (SELECT count(*) FROM blend_archive)::float8 AS n
  `);
  const sz = size.rows[0] as Record<string, unknown>;
  const n = Number(sz.n);
  console.log(
    `\nblend_archive: ${sz.pretty}, ${n.toLocaleString('en-US')} rows, ${n ? Math.round(Number(sz.bytes) / n) : 0} bytes per row`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
