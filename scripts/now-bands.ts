/**
 * Every tracked resort's Now card values per band, from the loader and builder the page uses, with the
 * nearest current station's elevation offset to show why a band is measured or forecast. Read-only.
 *
 *   npm run now:bands
 */
import { asc } from 'drizzle-orm';
import { db } from '../lib/db/client';
import { isTracked, resorts } from '../lib/db/schema';
import { loadNowInputs } from '../lib/observed/load';
import { buildNow, MEASURED_MAX_AGE_H, NOW_BANDS } from '../lib/observed/now';

async function main() {
  const now = new Date();
  const tracked = await db.select({ id: resorts.id, slug: resorts.slug }).from(resorts).where(isTracked).orderBy(asc(resorts.slug));
  const inputs = await loadNowInputs(tracked.map((r) => r.id), now);

  const missing = tracked.filter((r) => !inputs.has(r.id)).map((r) => r.slug);
  const rows = tracked.flatMap(({ id, slug }) => {
    const input = inputs.get(id);
    if (!input) return [];
    const built = buildNow(input);
    return NOW_BANDS.map((band) => {
      const b = built[band];
      const current = input.stations.filter(
        (s) => s.reading && now.getTime() - s.reading.observedAt.getTime() < MEASURED_MAX_AGE_H * 3_600_000,
      );
      const nearest = current.sort((x, y) => Math.abs(x.elevM - b.elevM) - Math.abs(y.elevM - b.elevM))[0];
      return {
        slug,
        band,
        elevM: b.elevM,
        source: b.temp.known ? b.temp.source : 'unknown',
        tempC: b.temp.known ? b.temp.c : b.temp.reason,
        station: b.temp.known && b.temp.source === 'measured' ? b.temp.station : '',
        nearestCurrent: nearest ? `${nearest.name} ${nearest.elevM - b.elevM >= 0 ? '+' : ''}${nearest.elevM - b.elevM} m` : `none of ${input.stations.length}`,
        chillC: b.windChillC ?? '',
        windKph: b.wind.known ? b.wind.kph : '—',
        sky: b.sky.known ? b.sky.label : '—',
        snowLastHourCm: b.snowLastHour.known ? b.snowLastHour.cm : '—',
      };
    });
  });
  console.log(`now ${now.toISOString()}, ${tracked.length} tracked resorts`);
  console.table(rows);
  console.log(`${rows.filter((r) => r.source === 'measured').length} of ${rows.length} bands measured`);
  if (missing.length) console.log(`no base and summit points: ${missing.join(', ')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
