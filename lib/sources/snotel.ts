/**
 * NRCS AWDB client: daily SNOTEL observations, converted to metric.
 *
 *   GET https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data
 *       ?stationTriplets=842:CO:SNTL,415:CO:SNTL&elements=WTEQ,SNWD,PREC,TMAX,TMIN
 *       &duration=DAILY&beginDate=2026-11-01&endDate=2026-12-03
 *
 * AWDB returns inches (WTEQ, SNWD, PREC) and °F (TMAX, TMIN). Dates are station-local calendar days.
 * PREC is water-year-to-date accumulation (resets to 0 on Oct 1), so daily precip is a difference.
 */
import { z } from 'zod';

const DATA_URL = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data';
const USER_AGENT = process.env.NWS_USER_AGENT ?? 'snowcast/0.1';
const TRIPLETS_PER_REQUEST = 50;
const DAY_MS = 86_400_000;
/** A PREC drop larger than this (inches) mid-season is a gauge reset or bad data, not noise. */
const PREC_NOISE_IN = 0.2;

const ELEMENT_UNITS = { WTEQ: 'in', SNWD: 'in', PREC: 'in', TMAX: 'degF', TMIN: 'degF' } as const;
type Element = keyof typeof ELEMENT_UNITS;
const ELEMENTS = Object.keys(ELEMENT_UNITS) as Element[];

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const ElementData = z
  .object({
    stationElement: z.object({
      elementCode: z.enum(ELEMENTS),
      storedUnitCode: z.string(),
      durationName: z.literal('DAILY'),
    }),
    values: z.array(z.object({ date: isoDate, value: z.number().nullable().optional() })),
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

const DataResponse = z.array(
  z.object({
    stationTriplet: z.string(),
    data: z.array(ElementData),
  }),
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
  series: Partial<Record<Element, Map<string, number | null | undefined>>>,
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
  for (let i = 0; i < triplets.length; i += TRIPLETS_PER_REQUEST) {
    const params = new URLSearchParams({
      stationTriplets: triplets.slice(i, i + TRIPLETS_PER_REQUEST).join(','),
      elements: ELEMENTS.join(','),
      duration: 'DAILY',
      beginDate: addDays(beginDate, -1),
      endDate,
    });
    const stations = DataResponse.parse(await getJson(`${DATA_URL}?${params}`));
    for (const st of stations) {
      const series: Partial<Record<Element, Map<string, number | null | undefined>>> = {};
      for (const el of st.data) {
        series[el.stationElement.elementCode] = new Map(el.values.map((x) => [x.date, x.value]));
      }
      out.push(...toDailyObservations(st.stationTriplet, series, beginDate, endDate));
    }
  }
  return out;
}
