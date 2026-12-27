/**
 * Observed new snow for every resort, tracked and on-demand: 24 h, 72 h and 7 d in inches with each value's
 * source, then how many resorts each source covers per window, overall and by state. Read-only.
 *
 *   npm run observed:snow
 */
import { asc } from 'drizzle-orm';
import { db } from '../lib/db/client';
import { resorts } from '../lib/db/schema';
import { estimateNewSnow, type NewSnow, sourceLabel, type Window, WINDOWS } from '../lib/observed/estimate';
import { loadEstimateInputs } from '../lib/observed/load';
import { cmToIn } from '../lib/units';

const SOURCES: readonly NewSnow['source'][] = ['report', 'snotel', 'blend', 'none'];
const windows = Object.keys(WINDOWS) as Window[];

const inches = (e: NewSnow) => (e.cm === null ? '—' : `${cmToIn(e.cm).toFixed(1)} in`);

async function main() {
  const now = new Date();
  const all = await db
    .select({ id: resorts.id, slug: resorts.slug, tier: resorts.tier, state: resorts.state })
    .from(resorts)
    .orderBy(asc(resorts.tier), asc(resorts.state), asc(resorts.slug));
  const inputs = await loadEstimateInputs(undefined, now);
  const rows = all.map((r) => ({ ...r, snow: estimateNewSnow(inputs.get(r.id)!) }));

  console.log(`Observed new snow as of ${now.toISOString()}, ${rows.length} resorts\n`);
  for (const r of rows) {
    const cells = windows.map((w) => `${w} ${inches(r.snow[w])} (${sourceLabel(r.snow[w], now)})`);
    console.log(`${r.tier.padEnd(9)} ${r.state} ${r.slug.padEnd(36)} ${cells.join(' · ')}`);
  }

  const count = (subset: typeof rows, w: Window) =>
    Object.fromEntries(SOURCES.map((s) => [s, subset.filter((r) => r.snow[w].source === s).length]));
  console.log('\nResorts by source');
  console.table(Object.fromEntries(windows.map((w) => [w, count(rows, w)])));

  console.log('By state: report / snotel / blend / none');
  const states = [...new Set(rows.map((r) => r.state))].sort();
  console.table(
    Object.fromEntries(
      states.map((st) => {
        const subset = rows.filter((r) => r.state === st);
        return [st, { resorts: subset.length, ...Object.fromEntries(windows.map((w) => [w, Object.values(count(subset, w)).join(' / ')])) }];
      }),
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
