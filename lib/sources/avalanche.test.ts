import { describe, expect, it } from 'vitest';
import { type AvalancheZone, ratingDate, ratingOf, zoneForPoint } from './avalanche';

/** A square zone from (lon0, lat0) to (lon0 + size, lat0 + size). */
function square(id: number, lon0: number, lat0: number, size = 0.5, props: Partial<AvalancheZone['properties']> = {}): AvalancheZone {
  const ring = [
    [lon0, lat0],
    [lon0 + size, lat0],
    [lon0 + size, lat0 + size],
    [lon0, lat0 + size],
    [lon0, lat0],
  ];
  return {
    type: 'Feature',
    id,
    properties: {
      name: 'CAIC zone',
      center_id: 'CAIC',
      timezone: 'America/Denver',
      off_season: false,
      danger_level: 2,
      link: null,
      start_date: '2026-12-06T23:30:00',
      end_date: '2026-12-07T23:30:00',
      ...props,
    },
    geometry: { type: 'Polygon', coordinates: [ring] },
  };
}

describe('zoneForPoint', () => {
  const zones = [square(1, -107, 39), square(2, -106, 39)];

  it('finds the zone containing the point (lat, lon order in, GeoJSON lon, lat inside)', () => {
    expect(zoneForPoint(zones, 39.25, -105.75)).toMatchObject({ zone: { id: 2 }, distanceKm: 0 });
    expect(zoneForPoint(zones, 39.25, -106.75)?.zone.id).toBe(1);
  });

  it('returns null outside every zone when no gap is allowed', () => {
    expect(zoneForPoint(zones, 39.25, -106.3)).toBeNull();
  });

  it('falls back to the nearest zone within the gap', () => {
    // -106.48 is ~1.7 km east of zone 1's edge (-106.5) and ~41 km from zone 2; -106.25 is ~22 km from either.
    const m = zoneForPoint(zones, 39.25, -106.48, 5);
    expect(m?.zone.id).toBe(1);
    expect(m?.distanceKm).toBeCloseTo(1.72, 1);
    expect(zoneForPoint(zones, 39.25, -106.25, 5)).toBeNull();
  });

  it('handles MultiPolygon zones', () => {
    const a = square(3, -110, 40);
    const b = square(3, -108, 40);
    const multi: AvalancheZone = {
      ...a,
      geometry: { type: 'MultiPolygon', coordinates: [a.geometry.coordinates as number[][][], b.geometry.coordinates as number[][][]] },
    };
    expect(zoneForPoint([multi], 40.25, -107.75)?.zone.id).toBe(3);
  });
});

describe('ratingDate', () => {
  it("dates CAIC's 4:30 PM forecast to the next day", () => {
    expect(ratingDate('2026-12-06T23:30:00', '2026-12-07T23:30:00', 'America/Denver')).toBe('2026-12-07');
  });

  it('dates a morning forecast to its own day', () => {
    expect(ratingDate('2026-12-07T13:35:00', '2026-12-08T07:00:00', 'America/Denver')).toBe('2026-12-07');
  });
});

describe('ratingOf', () => {
  it('returns the level keyed by center, zone id and local date', () => {
    expect(ratingOf(square(2755, -106, 39))).toEqual({ centerId: 'CAIC', zone: '2755', date: '2026-12-07', level: 2 });
  });

  it('skips unrated, off-season and undated zones', () => {
    expect(ratingOf(square(1, 0, 0, 1, { danger_level: -1 }))).toBeNull();
    expect(ratingOf(square(1, 0, 0, 1, { danger_level: 0 }))).toBeNull();
    expect(ratingOf(square(1, 0, 0, 1, { off_season: true }))).toBeNull();
    expect(ratingOf(square(1, 0, 0, 1, { start_date: null }))).toBeNull();
  });
});
