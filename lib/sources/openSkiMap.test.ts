import { describe, expect, it } from 'vitest';
import { FILTER_REASONS, parseSkiAreas, type FilterReason } from './openSkiMap';

const id = (n: number) => n.toString(16).padStart(40, '0');

type Geometry =
  | { type: 'Point'; coordinates: number[] }
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] };

interface Spec {
  id?: string;
  name?: string | null;
  status?: string | null;
  activities?: string[];
  places?: { iso3166_1Alpha2: string | null; iso3166_2: string | null; localized?: unknown }[];
  min?: number | null;
  max?: number | null;
  geometry?: Geometry;
}

function feature(s: Spec) {
  return {
    type: 'Feature',
    properties: {
      id: s.id ?? id(1),
      name: s.name === undefined ? 'Test Ski Area' : s.name,
      type: 'skiArea',
      status: s.status === undefined ? 'operating' : s.status,
      activities: s.activities ?? ['downhill'],
      places: s.places ?? [{ iso3166_1Alpha2: 'US', iso3166_2: 'US-CO' }],
      statistics: { minElevation: s.min === undefined ? 2500.4 : s.min, maxElevation: s.max === undefined ? 3100.6 : s.max },
    },
    geometry: s.geometry ?? { type: 'Point', coordinates: [-106.123456, 39.654321] },
  };
}

const collection = (...specs: Spec[]) => ({ type: 'FeatureCollection', features: specs.map(feature) });

/** A closed square ring with its south-west corner at (lon, lat). */
function square(lon: number, lat: number, size: number): number[][] {
  return [
    [lon, lat],
    [lon + size, lat],
    [lon + size, lat + size],
    [lon, lat + size],
    [lon, lat],
  ];
}

/** The filter counts with every reason at zero except those given. */
function counts(nonZero: Partial<Record<FilterReason, number>>): Record<FilterReason, number> {
  return { ...Object.fromEntries(FILTER_REASONS.map((r) => [r, 0])), ...nonZero } as Record<FilterReason, number>;
}

describe('parseSkiAreas', () => {
  it('turns a Point area into a ski area with rounded coordinates and elevations', () => {
    const { areas, filtered } = parseSkiAreas(collection({ id: id(7), name: ' Eldora ' }));
    expect(areas).toEqual([
      { sourceId: id(7), name: 'Eldora', state: 'CO', lat: 39.65432, lon: -106.12346, baseElevM: 2500, summitElevM: 3101, aliases: '' },
    ]);
    expect(filtered).toEqual(counts({}));
  });

  it("places a Polygon area at the mean of its outer ring's corners", () => {
    const geometry: Geometry = { type: 'Polygon', coordinates: [square(-106, 39, 0.2), square(-105.95, 39.05, 0.01)] };
    const [area] = parseSkiAreas(collection({ geometry })).areas;
    expect([area.lat, area.lon]).toEqual([39.1, -105.9]);
  });

  it('places a MultiPolygon area on its largest polygon', () => {
    const geometry: Geometry = {
      type: 'MultiPolygon',
      coordinates: [[square(-110, 45, 0.01)], [square(-106, 39, 0.2)]],
    };
    const [area] = parseSkiAreas(collection({ geometry })).areas;
    expect([area.lat, area.lon]).toEqual([39.1, -105.9]);
  });

  it('takes the first US state of an area on a state line', () => {
    const places = [
      { iso3166_1Alpha2: 'US', iso3166_2: 'US-ID' },
      { iso3166_1Alpha2: 'US', iso3166_2: 'US-WY' },
    ];
    expect(parseSkiAreas(collection({ places })).areas[0].state).toBe('ID');
  });

  it("names the towns of the area's places once each, in file order", () => {
    const place = (locality: string | null) => ({
      iso3166_1Alpha2: 'US',
      iso3166_2: 'US-WY',
      localized: { en: { region: 'Wyoming', country: 'United States', locality } },
    });
    const places = [place('Teton Village'), place(null), place(' Jackson '), place('Teton Village'), place('  ')];
    expect(parseSkiAreas(collection({ places })).areas[0].aliases).toBe('Teton Village, Jackson');
  });

  it('gives an area whose places name no town empty aliases', () => {
    const places = [{ iso3166_1Alpha2: 'US', iso3166_2: 'US-WY', localized: { en: null } }];
    expect(parseSkiAreas(collection({ places })).areas[0].aliases).toBe('');
  });

  it('counts each left-out feature under the first reason that applies', () => {
    const { areas, filtered } = parseSkiAreas(
      collection(
        { id: id(1) }, // kept
        { id: id(2), places: [{ iso3166_1Alpha2: 'CA', iso3166_2: 'CA-BC' }] },
        { id: id(3), status: 'abandoned' },
        { id: id(4), activities: ['nordic'] },
        { id: id(5), name: null },
        { id: 'f897d755-59a7-46e4-ba72-047440278d54' }, // generated area, id changes every build
        { id: id(6), places: [{ iso3166_1Alpha2: 'US', iso3166_2: null }] },
        { id: id(7), min: null, max: null },
        { id: id(8), min: 1000, max: 1020 },
        { id: id(9), activities: ['nordic'], status: 'abandoned' }, // not_operating wins
      ),
    );
    expect(areas.map((a) => a.sourceId)).toEqual([id(1)]);
    expect(filtered).toEqual(
      counts({
        not_us: 1,
        not_operating: 2,
        not_downhill: 1,
        unnamed: 1,
        unstable_id: 1,
        no_state: 1,
        no_elevation: 1,
        low_vertical: 1,
      }),
    );
  });

  it('counts a malformed feature as invalid instead of failing the whole file', () => {
    const broken = { ...feature({ id: id(2) }), geometry: { type: 'LineString', coordinates: [] } };
    const { areas, filtered } = parseSkiAreas({ type: 'FeatureCollection', features: [feature({ id: id(1) }), broken] });
    expect(areas).toHaveLength(1);
    expect(filtered.invalid).toBe(1);
  });

  it('throws when the file is not a FeatureCollection', () => {
    expect(() => parseSkiAreas({ type: 'Feature' })).toThrow();
  });

  it('drops the second mapping of one resort, keeping the outlined one', () => {
    const outline: Geometry = { type: 'Polygon', coordinates: [square(-72.92, 43.11, 0.01)] };
    const point: Geometry = { type: 'Point', coordinates: [-72.913, 43.118] }; // ~0.4 km from the outline's center
    const { areas, filtered } = parseSkiAreas(
      collection(
        { id: id(1), name: 'Stratton Mountain Resort', geometry: point, min: 500, max: 1200 },
        { id: id(2), name: 'Stratton Mountain', geometry: outline, min: 580, max: 1180 },
      ),
    );
    expect(areas.map((a) => a.sourceId)).toEqual([id(2)]);
    expect(filtered.duplicate).toBe(1);
  });

  it('keeps the larger vertical, then the lower id, when both mappings are points', () => {
    const at: Geometry = { type: 'Point', coordinates: [-79.42, 39.03] };
    const bigger = parseSkiAreas(
      collection(
        { id: id(1), name: 'Canaan Valley Ski Resort', geometry: at, min: 1000, max: 1200 },
        { id: id(2), name: 'Canaan Valley Resort', geometry: at, min: 990, max: 1300 },
      ),
    );
    expect(bigger.areas.map((a) => a.sourceId)).toEqual([id(2)]);

    const tie = parseSkiAreas(
      collection({ id: id(9), name: 'Canaan Valley', geometry: at }, { id: id(3), name: 'Canaan Valley', geometry: at }),
    );
    expect(tie.areas.map((a) => a.sourceId)).toEqual([id(3)]);
  });

  it('keeps close neighbours with different names, and far-apart areas with the same name', () => {
    const { areas, filtered } = parseSkiAreas(
      collection(
        { id: id(1), name: 'Alta Ski Area', geometry: { type: 'Point', coordinates: [-111.6385, 40.5884] } },
        { id: id(2), name: 'Snowbird', geometry: { type: 'Point', coordinates: [-111.6448, 40.5829] } },
        { id: id(3), name: 'Snow Valley', geometry: { type: 'Point', coordinates: [-117.04, 34.22] } },
        { id: id(4), name: 'Snow Valley', geometry: { type: 'Point', coordinates: [-73.1, 43.3] } },
      ),
    );
    expect(areas.map((a) => a.name)).toEqual(['Alta Ski Area', 'Snowbird', 'Snow Valley', 'Snow Valley']);
    expect(filtered.duplicate).toBe(0);
  });

  it('returns areas in sourceId order whatever the file order', () => {
    const { areas } = parseSkiAreas(
      collection(
        { id: id(3), name: 'C', geometry: { type: 'Point', coordinates: [-100, 40] } },
        { id: id(1), name: 'A', geometry: { type: 'Point', coordinates: [-101, 40] } },
        { id: id(2), name: 'B', geometry: { type: 'Point', coordinates: [-102, 40] } },
      ),
    );
    expect(areas.map((a) => a.sourceId)).toEqual([id(1), id(2), id(3)]);
  });
});
