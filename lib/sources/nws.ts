/**
 * National Weather Service (api.weather.gov) clients.
 *
 * - fetchGridpointSnowfall: gridpoint snowfallAmount, split from NWS time intervals into hours.
 * - fetchLatestDiscussion: newest Area Forecast Discussion (AFD) for a forecast office.
 *
 * NWS asks every client to send an identifying User-Agent, ideally with contact details:
 * set NWS_USER_AGENT, e.g. "snowcast (you@example.com)".
 */
import { z } from 'zod';

const BASE_URL = 'https://api.weather.gov';
const USER_AGENT = process.env.NWS_USER_AGENT ?? 'snowcast/0.1';
const HOUR_MS = 3_600_000;

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const Problem = z.object({ title: z.string().optional(), detail: z.string().optional() });

async function getJson(url: string, accept: string, attempts = 3): Promise<unknown> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: accept },
        signal: AbortSignal.timeout(30_000),
      });
      const body: unknown = await res.json().catch(() => null);
      if (res.ok) return body;
      const p = Problem.safeParse(body);
      const detail = p.success ? (p.data.detail ?? p.data.title) : res.statusText;
      lastErr = new Error(`NWS ${res.status} for ${url}: ${detail}`);
      // Gridpoint endpoints throw sporadic 5xx while grids regenerate; 4xx won't fix itself.
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) {
      lastErr = err;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// ISO 8601 intervals
// ---------------------------------------------------------------------------

const DURATION_RE = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/;

/** Whole hours in an NWS duration such as PT6H, P1D or P1DT6H. */
export function durationHours(duration: string): number {
  const m = DURATION_RE.exec(duration);
  if (!m || duration === 'P' || duration.endsWith('T')) throw new Error(`Unsupported duration: ${duration}`);
  const [, d = '0', h = '0', min = '0'] = m;
  const minutes = Number(d) * 1440 + Number(h) * 60 + Number(min);
  if (minutes % 60 !== 0) throw new Error(`Duration is not whole hours: ${duration}`);
  return minutes / 60;
}

/** Parse "2026-12-14T06:00:00+00:00/PT6H" into a start time and a length in hours. */
export function parseValidTime(validTime: string): { start: Date; hours: number } {
  const [startStr, duration, extra] = validTime.split('/');
  if (!duration || extra !== undefined) throw new Error(`Unsupported validTime: ${validTime}`);
  const start = new Date(startStr);
  if (Number.isNaN(start.getTime())) throw new Error(`Bad start time in validTime: ${validTime}`);
  if (start.getTime() % HOUR_MS !== 0) throw new Error(`Start not on the hour: ${validTime}`);
  const hours = durationHours(duration);
  if (hours < 1) throw new Error(`Zero-length validTime: ${validTime}`);
  return { start, hours };
}

// ---------------------------------------------------------------------------
// Gridpoint snowfall
// ---------------------------------------------------------------------------

const GridpointResponse = z.object({
  properties: z.object({
    updateTime: z.iso.datetime({ offset: true }),
    snowfallAmount: z.object({
      uom: z.literal('wmoUnit:mm'),
      values: z.array(z.object({ validTime: z.string(), value: z.number().nonnegative().nullable() })),
    }),
  }),
});

/** Snow that falls in the hour starting at validTime, in mm of snow depth (not water). */
export interface HourlySnowfall {
  validTime: Date;
  snowfallMm: number;
}

export interface GridpointSnowfall {
  /** When NWS last regenerated this grid; check it to spot a stale grid. */
  updateTime: Date;
  hours: HourlySnowfall[];
}

/** Spread each interval's amount evenly over its hours. Intervals with a null value are skipped. */
export function splitIntoHours(values: { validTime: string; value: number | null }[]): HourlySnowfall[] {
  const byHour = new Map<number, number>();
  for (const { validTime, value } of values) {
    if (value === null) continue;
    const { start, hours } = parseValidTime(validTime);
    for (let h = 0; h < hours; h++) {
      const t = start.getTime() + h * HOUR_MS;
      if (byHour.has(t)) throw new Error(`Overlapping snowfallAmount intervals at ${new Date(t).toISOString()}`);
      byHour.set(t, value / hours);
    }
  }
  return [...byHour]
    .sort((a, b) => a[0] - b[0])
    .map(([t, mm]) => ({ validTime: new Date(t), snowfallMm: mm }));
}

export async function fetchGridpointSnowfall(office: string, gridX: number, gridY: number): Promise<GridpointSnowfall> {
  const url = `${BASE_URL}/gridpoints/${office}/${gridX},${gridY}`;
  const { properties } = GridpointResponse.parse(await getJson(url, 'application/geo+json'));
  return {
    updateTime: new Date(properties.updateTime),
    hours: splitIntoHours(properties.snowfallAmount.values),
  };
}

// ---------------------------------------------------------------------------
// Area Forecast Discussion
// ---------------------------------------------------------------------------

const ProductList = z.object({
  '@graph': z.array(
    z.object({
      '@id': z.url(),
      issuanceTime: z.iso.datetime({ offset: true }),
    }),
  ),
});

const Product = z.object({
  id: z.string().min(1),
  productCode: z.literal('AFD'),
  issuanceTime: z.iso.datetime({ offset: true }),
  productText: z.string().min(1),
});

/** Matches nws_discussions. */
export interface Discussion {
  productId: string;
  office: string;
  issuedAt: Date;
  text: string;
}

/**
 * Newest AFD for an office, or null if it has none listed. `office` is the three-letter grid id
 * stored on resorts.nws_office (e.g. "GJT"), and is returned as given.
 */
export async function fetchLatestDiscussion(office: string): Promise<Discussion | null> {
  const list = ProductList.parse(
    await getJson(`${BASE_URL}/products/types/AFD/locations/${office}`, 'application/ld+json'),
  );
  const newest = list['@graph'].toSorted((a, b) => Date.parse(b.issuanceTime) - Date.parse(a.issuanceTime))[0];
  if (!newest) return null;

  const product = Product.parse(await getJson(newest['@id'], 'application/ld+json'));
  return {
    productId: product.id,
    office,
    issuedAt: new Date(product.issuanceTime),
    text: product.productText,
  };
}
