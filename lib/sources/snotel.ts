/**
 * NRCS AWDB client: daily and hourly SNOTEL observations, converted to metric.
 *
 *   GET https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data
 *       ?stationTriplets=842:CO:SNTL,415:CO:SNTL&elements=WTEQ,SNWD,PREC,TMAX,TMIN
 *       &duration=DAILY&beginDate=2026-11-01&endDate=2026-12-03
 *
 * AWDB returns inches (WTEQ, SNWD, PREC) and °F (TMAX, TMIN, TOBS). Daily dates are station-local
 * calendar days. PREC is water-year-to-date accumulation (resets to 0 on Oct 1), so daily precip is a
 * difference.
 *
 * Hourly (duration=HOURLY, stamps "YYYY-MM-DD HH:MM") has no TMAX/TMIN; TOBS is the hour's temperature.
 * Stamps carry no offset: they're in the station's dataTimeZone (hours from UTC, from the stations
 * endpoint), which needn't match the resort's time zone.
 */
import { z } from 'zod';

const DATA_URL = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data';
const STATIONS_URL = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/stations';
const USER_AGENT = process.env.NWS_USER_AGENT ?? 'snowcast/0.1';
const TRIPLETS_PER_REQUEST = 50;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** A PREC drop larger than this (inches) mid-season is a gauge reset or bad data, not noise. */
const PREC_NOISE_IN = 0.2;

const ELEMENT_UNITS = { WTEQ: 'in', SNWD: 'in', PREC: 'in', TMAX: 'degF', TMIN: 'degF', TOBS: 'degF' } as const;
type Element = keyof typeof ELEMENT_UNITS;
const DAILY_ELEMENTS: readonly Element[] = ['WTEQ', 'SNWD', 'PREC', 'TMAX', 'TMIN'];
const HOURLY_ELEMENTS: readonly Element[] = ['WTEQ', 'SNWD', 'TOBS'];

type Duration = 'DAILY' | 'HOURLY';
/** One station's values per element, keyed by AWDB's date stamp. */
type Series = Partial<Record<Element, Map<string, number | null | undefined>>>;

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const STAMP: Record<Duration, z.ZodString> = {
  DAILY: isoDate,
  HOURLY: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
};

const elementData = (duration: Duration) =>
  z
    .object({
      stationElement: z.object({
        elementCode: z.enum(Object.keys(ELEMENT_UNITS) as Element[]),
        storedUnitCode: z.string(),
        durationName: z.literal(duration),
      }),
      values: z.array(z.object({ date: STAMP[duration], value: z.number().nullable().optional() })),
    })
    .superRefine((d, ctx) => {
      const { elementCode, storedUnitCode } = d.stationElement;
      if (storedUnitCode !== ELEMENT_UNITS[elementCode]) {
        ctx.addIssue({
          code: 'custom',
          path: ['stationElement', 'storedUnitCode'],
          message: `${elementCode} in ${storedUnitCode}, expected ${ELEMENT_UNITS[elementCode]}`,
        });
      }
    });

const dataResponse = (duration: Duration) =>
  z.array(
    z.object({
      stationTriplet: z.string(),
      data: z.array(elementData(duration)),
    }),
  );
const DataResponse: Record<Duration, ReturnType<typeof dataResponse>> = {
  DAILY: dataResponse('DAILY'),
  HOURLY: dataResponse('HOURLY'),
};

const StationsResponse = z.array(
  z.object({ stationTriplet: z.string(), dataTimeZone: z.number().nullable().optional() }),
);

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;
const inToMm = (x: number) => round(x * 25.4, 2);
const inToCm = (x: number) => round(x * 2.54, 1);
const fToC = (x: number) => round(((x - 32) * 5) / 9, 1);

/** Matches the observations table. Null where the station has no reading. */
export interface DailyObservation {
  triplet: string;
  date: string; // YYYY-MM-DD, station-local
  sweMm: number | null;
  depthCm: number | null;
  precipMm: number | null;
  tminC: number | null;
  tmaxC: number | null;
}

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * Daily precip (inches) for `date` from water-year-to-date PREC: today's value minus yesterday's.
 * - Oct 1: the accumulation restarts, so the day's amount is today's value itself.
 * - Yesterday missing: null (the difference would span several days).
 * - Small negative (gauge noise): 0. Larger negative mid-season: null.
 */
export function dailyPrecipIn(date: string, today: number | null | undefined, yesterday: number | null | undefined): number | null {
  if (today == null) return null;
  if (date.endsWith('-10-01')) return today;
  if (yesterday == null) return null;
  const diff = today - yesterday;
  if (diff >= 0) return diff;
  return -diff <= PREC_NOISE_IN ? 0 : null;
}

/** Convert one station's element series into daily rows for dates in [beginDate, endDate]. */
export function toDailyObservations(
  triplet: string,
  series: Series,
  beginDate: string,
  endDate: string,
): DailyObservation[] {
  const dates = new Set<string>();
  for (const s of Object.values(series)) for (const d of s.keys()) dates.add(d);

  const v = (el: Element, d: string) => series[el]?.get(d) ?? null;
  const rows: DailyObservation[] = [];
  for (const date of [...dates].sort()) {
    if (date < beginDate || date > endDate) continue;
    const precip = dailyPrecipIn(date, v('PREC', date), v('PREC', addDays(date, -1)));
    const row: DailyObservation = {
      triplet,
      date,
      sweMm: v('WTEQ', date) === null ? null : inToMm(v('WTEQ', date)!),
      depthCm: v('SNWD', date) === null ? null : inToCm(v('SNWD', date)!),
      precipMm: precip === null ? null : inToMm(precip),
      tminC: v('TMIN', date) === null ? null : fToC(v('TMIN', date)!),
      tmaxC: v('TMAX', date) === null ? null : fToC(v('TMAX', date)!),
    };
    if ([row.sweMm, row.depthCm, row.precipMm, row.tminC, row.tmaxC].some((x) => x !== null)) rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function getJson(url: string, attempts = 3): Promise<unknown> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(60_000) });
      if (res.ok) return await res.json();
      lastErr = new Error(`AWDB ${res.status} for ${url}: ${(await res.text()).slice(0, 200)}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) {
      lastErr = err;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  throw lastErr;
}

/** Called with 1 as each AWDB request is sent. */
type CallMeter = (calls: number) => void;

function* batches(triplets: readonly string[]) {
  for (let i = 0; i < triplets.length; i += TRIPLETS_PER_REQUEST) yield triplets.slice(i, i + TRIPLETS_PER_REQUEST);
}

/** One request for up to TRIPLETS_PER_REQUEST stations: each station's series, in response order. */
async function fetchSeries(
  triplets: readonly string[],
  duration: Duration,
  elements: readonly Element[],
  beginDate: string,
  endDate: string,
): Promise<Map<string, Series>> {
  const params = new URLSearchParams({
    stationTriplets: triplets.join(','),
    elements: elements.join(','),
    duration,
    beginDate,
    endDate,
  });
  const stations = DataResponse[duration].parse(await getJson(`${DATA_URL}?${params}`));
  const out = new Map<string, Series>();
  for (const st of stations) {
    const series: Series = {};
    for (const el of st.data) series[el.stationElement.elementCode] = new Map(el.values.map((x) => [x.date, x.value]));
    out.set(st.stationTriplet, series);
  }
  return out;
}

/**
 * Daily observations for each station and date in [beginDate, endDate] (YYYY-MM-DD, inclusive).
 * Fetches one extra day before beginDate so the first day's precip can be computed. Stations
 * AWDB doesn't know are absent from the result; days with no readings at all are omitted.
 */
export async function fetchDailyObservations(
  triplets: readonly string[],
  beginDate: string,
  endDate: string,
): Promise<DailyObservation[]> {
  isoDate.parse(beginDate);
  isoDate.parse(endDate);
  if (beginDate > endDate) throw new Error(`beginDate ${beginDate} is after endDate ${endDate}`);

  const out: DailyObservation[] = [];
  for (const batch of batches(triplets)) {
    const stations = await fetchSeries(batch, 'DAILY', DAILY_ELEMENTS, addDays(beginDate, -1), endDate);
    for (const [triplet, series] of stations) out.push(...toDailyObservations(triplet, series, beginDate, endDate));
  }
  return out;
}

/** Each station's dataTimeZone (hours from UTC). Stations AWDB doesn't know, or with no zone, are absent. */
export async function fetchDataTimeZones(triplets: readonly string[], meter?: CallMeter): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const batch of batches(triplets)) {
    const params = new URLSearchParams({ stationTriplets: batch.join(','), returnStationElements: 'false' });
    meter?.(1);
    for (const st of StationsResponse.parse(await getJson(`${STATIONS_URL}?${params}`))) {
      if (st.dataTimeZone != null) out.set(st.stationTriplet, st.dataTimeZone);
    }
  }
  return out;
}

/** Matches the observations_hourly table. Null where the station has no reading. */
export interface HourlyObservation {
  triplet: string;
  observedAt: Date;
  sweMm: number | null;
  depthCm: number | null;
  tempC: number | null;
}

/** A UTC instant as the naive "YYYY-MM-DD HH:MM" stamp of a zone `offsetHours` from UTC. */
const localStamp = (t: number, offsetHours: number) =>
  new Date(t + offsetHours * HOUR_MS).toISOString().slice(0, 16).replace('T', ' ');

/**
 * Convert one station's hourly series (stamps in its dataTimeZone, `offsetHours` from UTC) into rows
 * observed at or after `since`. Hours with no readings at all are omitted.
 */
export function toHourlyObservations(triplet: string, offsetHours: number, series: Series, since: Date): HourlyObservation[] {
  const stamps = new Set<string>();
  for (const s of Object.values(series)) for (const d of s.keys()) stamps.add(d);

  const v = (el: Element, d: string) => series[el]?.get(d) ?? null;
  const rows: HourlyObservation[] = [];
  for (const stamp of [...stamps].sort()) {
    const observedAt = new Date(Date.parse(`${stamp.replace(' ', 'T')}:00Z`) - offsetHours * HOUR_MS);
    if (observedAt < since) continue;
    const swe = v('WTEQ', stamp);
    const depth = v('SNWD', stamp);
    const temp = v('TOBS', stamp);
    if (swe === null && depth === null && temp === null) continue;
    rows.push({
      triplet,
      observedAt,
      sweMm: swe === null ? null : inToMm(swe),
      depthCm: depth === null ? null : inToCm(depth),
      tempC: temp === null ? null : fToC(temp),
    });
  }
  return rows;
}

/**
 * Hourly observations from `since` to now for each station. Per batch, the request window is in
 * station-local time, widened by the batch's smallest and largest offsets so it covers [since, now]
 * for every station; rows are then filtered in UTC. Stations with no dataTimeZone are skipped.
 */
export async function fetchHourlyObservations(
  triplets: readonly string[],
  since: Date,
  now = new Date(),
  meter?: CallMeter,
): Promise<HourlyObservation[]> {
  const out: HourlyObservation[] = [];
  for (const batch of batches(triplets)) {
    const zones = await fetchDataTimeZones(batch, meter);
    const known = batch.filter((t) => zones.has(t));
    if (known.length === 0) continue;
    const offsets = known.map((t) => zones.get(t)!);
    const begin = localStamp(since.getTime(), Math.min(...offsets));
    const end = localStamp(now.getTime(), Math.max(...offsets));
    meter?.(1);
    const stations = await fetchSeries(known, 'HOURLY', HOURLY_ELEMENTS, begin, end);
    for (const [triplet, series] of stations) {
      const offset = zones.get(triplet);
      if (offset !== undefined) out.push(...toHourlyObservations(triplet, offset, series, since));
    }
  }
  return out;
}
