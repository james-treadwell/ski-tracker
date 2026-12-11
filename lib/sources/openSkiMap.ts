/**
 * OpenSkiMap ski areas: every ski area in OpenStreetMap (plus skimap.org), as one GeoJSON file.
 *
 *   GET https://tiles.openskimap.org/geojson/ski_areas.geojson
 *
 * properties.id is a stable 40-hex id, except on areas OpenSkiMap generates around unassigned runs,
 * which have no name, no sources and a UUID that isn't kept from one build to the next. statistics.minElevation/maxElevation are metres over the
 * area's runs and lifts; they are missing when OpenSkiMap linked no runs or lifts to the area. Each of
 * places[] may name a nearby town in localized.en.locality.
 * Data © OpenStreetMap contributors, ODbL.
 */
import { z } from 'zod';
import { haversineKm } from '../geo/distance';

export const SKI_AREAS_URL = 'https://tiles.openskimap.org/geojson/ski_areas.geojson';

/** Below this many metres from base to summit, an area is a tubing hill or a mapping fragment. */
const MIN_VERTICAL_M = 30;
/** Two areas this close with the same name (after dropping words like "ski") are one area mapped twice. */
const DUPLICATE_KM = 1;
const GENERIC_NAME_WORDS = new Set(['ski', 'skiing', 'resort', 'area', 'mountain', 'the']);

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const position = z.array(z.number()).min(2);
const ring = z.array(position).min(4);
const Geometry = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Point'), coordinates: position }),
  z.object({ type: z.literal('Polygon'), coordinates: z.array(ring).min(1) }),
  z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(z.array(ring).min(1)).min(1) }),
]);
type Geometry = z.infer<typeof Geometry>;

const Feature = z.object({
  properties: z.object({
    id: z.string(),
    name: z.string().nullable(),
    status: z.string().nullable(),
    activities: z.array(z.string()),
    places: z.array(
      z.object({
        iso3166_1Alpha2: z.string().nullish(),
        iso3166_2: z.string().nullish(),
        localized: z.object({ en: z.object({ locality: z.string().nullish() }).nullish() }).nullish(),
      }),
    ),
    statistics: z.object({ minElevation: z.number().nullish(), maxElevation: z.number().nullish() }),
  }),
  geometry: Geometry,
});

const FeatureCollection = z.object({ type: z.literal('FeatureCollection'), features: z.array(z.unknown()) });

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

export interface SkiArea {
  sourceId: string;
  name: string;
  /** Two-letter state code, e.g. "CO". */
  state: string;
  lat: number;
  lon: number;
  baseElevM: number;
  summitElevM: number;
  /** The distinct towns of the area's places, in file order, joined with ", "; '' if none is named. */
  aliases: string;
}

/** Why a feature was left out, in the order the checks run: each feature counts once, for the first that applies. */
export const FILTER_REASONS = [
  'invalid',
  'not_us',
  'not_operating',
  'not_downhill',
  'unnamed',
  'unstable_id',
  'no_state',
  'no_elevation',
  'low_vertical',
  'duplicate',
] as const;
export type FilterReason = (typeof FILTER_REASONS)[number];

type Candidate = { area: SkiArea; isPoint: boolean; vertical: number; nameKey: string };

/**
 * The operating US downhill ski areas in an OpenSkiMap ski_areas.geojson, sorted by sourceId,
 * with a count of the features left out for each reason. Throws if the input isn't a FeatureCollection.
 */
export function parseSkiAreas(geojson: unknown): { areas: SkiArea[]; filtered: Record<FilterReason, number> } {
  const filtered = Object.fromEntries(FILTER_REASONS.map((r) => [r, 0])) as Record<FilterReason, number>;
  const candidates: Candidate[] = [];

  for (const raw of FeatureCollection.parse(geojson).features) {
    const result = toCandidate(raw);
    if (typeof result === 'string') filtered[result]++;
    else candidates.push(result);
  }

  const kept = dropDuplicates(candidates);
  filtered.duplicate = candidates.length - kept.length;
  const areas = kept.map((c) => c.area).sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
  return { areas, filtered };
}

function toCandidate(raw: unknown): Candidate | FilterReason {
  const parsed = Feature.safeParse(raw);
  if (!parsed.success) return 'invalid';
  const { properties: p, geometry } = parsed.data;

  const usPlaces = p.places.filter((place) => place.iso3166_1Alpha2 === 'US');
  if (usPlaces.length === 0) return 'not_us';
  if (p.status !== 'operating') return 'not_operating';
  if (!p.activities.includes('downhill')) return 'not_downhill';
  const name = p.name?.trim();
  if (!name) return 'unnamed';
  if (!/^[0-9a-f]{40}$/.test(p.id)) return 'unstable_id';
  // An area on a state line lists both states; the first is the one OpenSkiMap puts it in.
  const state = usPlaces.map((place) => /^US-([A-Z]{2})$/.exec(place.iso3166_2 ?? '')?.[1]).find(Boolean);
  if (!state) return 'no_state';
  const { minElevation, maxElevation } = p.statistics;
  if (minElevation == null || maxElevation == null) return 'no_elevation';
  const baseElevM = Math.round(minElevation);
  const summitElevM = Math.round(maxElevation);
  if (summitElevM - baseElevM < MIN_VERTICAL_M) return 'low_vertical';

  const [lon, lat] = center(geometry).map(round5);
  const towns = p.places.flatMap((place) => place.localized?.en?.locality?.trim() || []);
  return {
    area: { sourceId: p.id, name, state, lat, lon, baseElevM, summitElevM, aliases: [...new Set(towns)].join(', ') },
    isPoint: geometry.type === 'Point',
    vertical: summitElevM - baseElevM,
    nameKey: nameKey(name),
  };
}

/** [lon, lat]: the point itself, or the mean of the outer ring's vertices (of the largest polygon). */
function center(geometry: Geometry): number[] {
  if (geometry.type === 'Point') return geometry.coordinates;
  const outer =
    geometry.type === 'Polygon'
      ? geometry.coordinates[0]
      : geometry.coordinates.map((polygon) => polygon[0]).reduce((a, b) => (ringArea(b) > ringArea(a) ? b : a));
  const vertices = outer.slice(0, -1); // GeoJSON rings repeat the first vertex at the end
  const mean = (i: number) => vertices.reduce((sum, v) => sum + v[i], 0) / vertices.length;
  return [mean(0), mean(1)];
}

/** Shoelace area in square degrees; only used to compare rings. */
function ringArea(points: number[][]): number {
  let twice = 0;
  for (let i = 0; i < points.length - 1; i++) twice += points[i][0] * points[i + 1][1] - points[i + 1][0] * points[i][1];
  return Math.abs(twice) / 2;
}

const round5 = (n: number) => Math.round(n * 1e5) / 1e5;

/** "Stratton Mountain Resort" and "Stratton" both become "stratton". */
function nameKey(name: string): string {
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !GENERIC_NAME_WORDS.has(word))
    .join(' ');
}

/**
 * Of two areas within DUPLICATE_KM with the same name key, keep the mapped outline over a bare point,
 * then the larger vertical, then the lower id.
 */
function dropDuplicates(candidates: Candidate[]): Candidate[] {
  const preferred = [...candidates].sort(
    (a, b) =>
      Number(a.isPoint) - Number(b.isPoint) ||
      b.vertical - a.vertical ||
      (a.area.sourceId < b.area.sourceId ? -1 : 1),
  );
  const keptByName = new Map<string, Candidate[]>();
  const kept: Candidate[] = [];
  for (const c of preferred) {
    const sameName = keptByName.get(c.nameKey) ?? [];
    const isDuplicate = sameName.some((k) => haversineKm(k.area.lat, k.area.lon, c.area.lat, c.area.lon) < DUPLICATE_KM);
    if (isDuplicate) continue;
    keptByName.set(c.nameKey, [...sameName, c]);
    kept.push(c);
  }
  return kept;
}
