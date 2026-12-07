/**
 * avalanche.org map layer: today's danger rating for every forecast zone in North America, as GeoJSON.
 *
 *   GET https://api.avalanche.org/v2/public/products/map-layer
 *
 * One feature per zone. CAIC names all of its zones "CAIC zone", so the feature id (stable across
 * days) is the zone key. danger_level is the highest rating of the day across elevations:
 * 1 low … 5 extreme; -1 and 0 mean no rating. start_date/end_date are UTC without a suffix.
 */
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import { z } from 'zod';

const MAP_LAYER_URL = 'https://api.avalanche.org/v2/public/products/map-layer';
const USER_AGENT = process.env.NWS_USER_AGENT ?? 'snowcast/0.1';

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const position = z.array(z.number()).min(2);
const ring = z.array(position).min(4);
const Geometry = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Polygon'), coordinates: z.array(ring) }),
  z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(z.array(ring)) }),
]);
const utcStamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/);

const Feature = z.object({
  type: z.literal('Feature'),
  id: z.union([z.number(), z.string()]),
  properties: z.object({
    name: z.string(),
    center_id: z.string(),
    timezone: z.string(),
    off_season: z.boolean().nullish(),
    danger_level: z.number().int().nullable(),
    link: z.string().nullish(),
    start_date: utcStamp.nullable(),
    end_date: utcStamp.nullable(),
  }),
  geometry: Geometry,
});

const MapLayer = z.object({ type: z.literal('FeatureCollection'), features: z.array(Feature) });

export type AvalancheZone = z.infer<typeof Feature>;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const KM_PER_DEG_LAT = 110.57;
const KM_PER_DEG_LON_EQUATOR = 111.32;

/**
 * Distance from the point to the zone's nearest edge, on a flat projection centered on the point:
 * accurate to well under 1% at the few-km scale this is used for.
 */
function edgeDistanceKm(zone: AvalancheZone, lat: number, lon: number): number {
  const kx = KM_PER_DEG_LON_EQUATOR * Math.cos((lat * Math.PI) / 180);
  const polygons = zone.geometry.type === 'Polygon' ? [zone.geometry.coordinates] : zone.geometry.coordinates;
  let min = Infinity;
  for (const polygon of polygons) {
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const ax = (ring[i - 1][0] - lon) * kx, ay = (ring[i - 1][1] - lat) * KM_PER_DEG_LAT;
        const bx = (ring[i][0] - lon) * kx, by = (ring[i][1] - lat) * KM_PER_DEG_LAT;
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
        min = Math.min(min, Math.hypot(ax + t * dx, ay + t * dy));
      }
    }
  }
  return min;
}

export interface ZoneMatch {
  zone: AvalancheZone;
  /** 0 when the point is inside the zone. */
  distanceKm: number;
}

/**
 * The zone containing the point; failing that, the nearest zone within maxGapKm. Forecast zones
 * cover backcountry terrain and some leave out the ski area itself (Steamboat sits ~2 km outside
 * CAIC's polygons). Zones don't overlap, so the first containing match wins.
 */
export function zoneForPoint(zones: readonly AvalancheZone[], lat: number, lon: number, maxGapKm = 0): ZoneMatch | null {
  const point = [lon, lat]; // GeoJSON order
  const inside = zones.find((z) => booleanPointInPolygon(point, z.geometry));
  if (inside) return { zone: inside, distanceKm: 0 };
  if (maxGapKm <= 0) return null;
  let best: ZoneMatch | null = null;
  for (const zone of zones) {
    const distanceKm = edgeDistanceKm(zone, lat, lon);
    if (distanceKm <= maxGapKm && (!best || distanceKm < best.distanceKm)) best = { zone, distanceKm };
  }
  return best;
}

/**
 * The calendar day a rating applies to: the date, in the center's timezone, of the middle of its
 * validity window. CAIC's 4:30 PM forecast runs 23:30Z to 23:30Z the next day, so its midpoint falls
 * early in the morning of the day it's for.
 */
export function ratingDate(startUtc: string, endUtc: string, timeZone: string): string {
  const mid = (Date.parse(`${startUtc}Z`) + Date.parse(`${endUtc}Z`)) / 2;
  if (!Number.isFinite(mid)) throw new Error(`bad validity window ${startUtc} – ${endUtc}`);
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(mid);
}

export interface DangerRating {
  centerId: string;
  zone: string;
  date: string; // YYYY-MM-DD, center-local
  level: number; // 1–5
}

/** A zone's rating, or null when it has none (off season, not yet issued, or -1/0). */
export function ratingOf(zone: AvalancheZone): DangerRating | null {
  const p = zone.properties;
  if (p.off_season || p.danger_level == null || p.danger_level < 1 || p.danger_level > 5) return null;
  if (!p.start_date || !p.end_date) return null;
  return { centerId: p.center_id, zone: String(zone.id), date: ratingDate(p.start_date, p.end_date, p.timezone), level: p.danger_level };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/** Every zone on the map, with its geometry. One request (~350 KB). */
export async function fetchAvalancheZones(attempts = 3): Promise<AvalancheZone[]> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(MAP_LAYER_URL, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(30_000) });
      if (res.ok) return MapLayer.parse(await res.json()).features;
      lastErr = new Error(`avalanche.org ${res.status}: ${(await res.text()).slice(0, 200)}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) {
      lastErr = err;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  throw lastErr;
}
