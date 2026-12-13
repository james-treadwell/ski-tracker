/** Open-Meteo response bodies for tests (lib/sources/openMeteo.test.ts, lib/on-demand.test.ts). */

export const H = 3600;
export const T0 = Date.UTC(2026, 11, 3) / 1000; // 2026-12-03T00:00Z

export const FORECAST_VARS = ['precipitation', 'snowfall', 'temperature_2m', 'temperature_850hPa', 'temperature_700hPa', 'freezing_level_height'];
const unitOf: Record<string, string> = { precipitation: 'mm', snowfall: 'cm', freezing_level_height: 'm' };

/**
 * One location of a /v1/forecast response: `only` variables for each model id (suffixed `_<id>` when
 * there are several), each series from `value`.
 */
export function forecastBody(
  ids: string[],
  value: (v: string, id: string, i: number) => number | null,
  only = FORECAST_VARS,
  time = [T0, T0 + H],
) {
  const hourly: Record<string, unknown> = { time };
  const hourly_units: Record<string, string> = { time: 'unixtime' };
  for (const id of ids) {
    for (const v of only) {
      const k = ids.length === 1 ? v : `${v}_${id}`;
      hourly[k] = time.map((_, i) => value(v, id, i));
      hourly_units[k] = unitOf[v] ?? '°C';
    }
  }
  return { latitude: 39.64, longitude: -106.37, elevation: 3001, hourly_units, hourly };
}

/** One location of a /v1/ensemble response: the control and `members` members, `value` mm every hour. */
export function ensembleBody({ members = 4, hours = 13, value = 1 } = {}) {
  const time = Array.from({ length: hours }, (_, i) => T0 + i * H);
  const hourly: Record<string, number[]> = { time, precipitation: time.map(() => value) };
  for (let m = 1; m <= members; m++) hourly[`precipitation_member${String(m).padStart(2, '0')}`] = time.map(() => value);
  return { latitude: 0, longitude: 0, elevation: 3001, hourly_units: { precipitation: 'mm' }, hourly };
}
