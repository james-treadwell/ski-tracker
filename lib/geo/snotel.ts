/** Active SNOTEL stations from the AWDB stations API, and the nearest ones to a resort. */
import { z } from 'zod';
import { haversineKm } from './distance';
import { getJson } from './http';

const FT_TO_M = 0.3048;

const AwdbStation = z.object({
  stationTriplet: z.string(),
  name: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number(), // feet
});

export async function fetchSnotelStations(states: string[]) {
  const params = new URLSearchParams({
    stationTriplets: states.map((s) => `*:${s}:SNTL`).join(','),
    activeOnly: 'true',
    returnForecastPointMetadata: 'false',
    returnReservoirMetadata: 'false',
    returnStationElements: 'false',
  });
  const json = await getJson(`https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/stations?${params}`);
  return z.array(AwdbStation).parse(json).map((s) => ({
    triplet: s.stationTriplet,
    name: s.name,
    lat: s.latitude,
    lon: s.longitude,
    elevM: Math.round(s.elevation * FT_TO_M),
  }));
}

export type Station = Awaited<ReturnType<typeof fetchSnotelStations>>[number];

/** Closest stations within range; weights are inverse-distance, normalised to sum to 1. */
export function nearestStations(
  point: { lat: number; lon: number; midElevM: number },
  stations: Station[],
  { maxKm, maxStations }: { maxKm: number; maxStations: number },
) {
  const near = stations
    .map((s) => ({ s, km: haversineKm(point.lat, point.lon, s.lat, s.lon) }))
    .filter((x) => x.km <= maxKm)
    .sort((a, b) => a.km - b.km)
    .slice(0, maxStations);
  const inv = near.map((x) => 1 / Math.max(x.km, 1)); // floor at 1 km so a co-located station can't take all weight
  const total = inv.reduce((a, b) => a + b, 0);
  return near.map((x, i) => ({
    triplet: x.s.triplet,
    name: x.s.name,
    distanceKm: Number(x.km.toFixed(2)),
    elevDiffM: x.s.elevM - point.midElevM, // station minus resort mid-mountain
    weight: Number((inv[i] / total).toFixed(4)),
  }));
}
