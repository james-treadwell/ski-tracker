import { describe, expect, it } from 'vitest';
import { haversineKm } from './distance';
import { nearestStations, type Station } from './snotel';

const KM_PER_DEG_LAT = haversineKm(0, 0, 1, 0);
const resort = { lat: 40, lon: -106, midElevM: 3000 };

/** A station `km` due north of the resort. */
const north = (triplet: string, km: number, elevM = 3000): Station => ({
  triplet,
  name: `Station ${triplet}`,
  lat: resort.lat + km / KM_PER_DEG_LAT,
  lon: resort.lon,
  elevM,
});

describe('nearestStations', () => {
  it('keeps the closest stations within range, nearest first, up to the cap', () => {
    const stations = [north('far', 31), north('c', 20), north('a', 5), north('d', 25), north('b', 10)];
    const links = nearestStations(resort, stations, { maxKm: 30, maxStations: 3 });
    expect(links.map((l) => l.triplet)).toEqual(['a', 'b', 'c']);
    expect(links.map((l) => l.distanceKm)).toEqual([5, 10, 20]);
  });

  it('widens with the radius and count it is given', () => {
    const stations = [north('a', 10), north('b', 40), north('c', 45), north('d', 49)];
    expect(nearestStations(resort, stations, { maxKm: 30, maxStations: 3 }).map((l) => l.triplet)).toEqual(['a']);
    expect(nearestStations(resort, stations, { maxKm: 50, maxStations: 3 }).map((l) => l.triplet)).toEqual(['a', 'b', 'c']);
  });

  it('returns no links when nothing is in range', () => {
    expect(nearestStations(resort, [north('a', 60)], { maxKm: 50, maxStations: 3 })).toEqual([]);
  });

  it('weights by inverse distance, normalised to 1, with a 1 km floor', () => {
    const links = nearestStations(resort, [north('a', 0.2), north('b', 1), north('c', 2)], { maxKm: 30, maxStations: 3 });
    // 1/1, 1/1, 1/2 over 2.5
    expect(links.map((l) => l.weight)).toEqual([0.4, 0.4, 0.2]);
  });

  it('rounds distance to 2 decimals and weight to 4, and reports station minus mid elevation', () => {
    const [a, b] = nearestStations(resort, [north('a', 3.14159, 3250), north('b', 7, 2900)], { maxKm: 30, maxStations: 3 });
    expect(a).toEqual({ triplet: 'a', name: 'Station a', distanceKm: 3.14, elevDiffM: 250, weight: 0.6902 });
    expect(b).toMatchObject({ distanceKm: 7, elevDiffM: -100, weight: 0.3098 });
  });
});
