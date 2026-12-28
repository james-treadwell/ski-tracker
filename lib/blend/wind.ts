/**
 * Wind for the blend. Directions are meteorological: where the wind blows from, degrees clockwise
 * from north. Averaging happens on u/v components, so 350° and 10° average to 0°, not 180°.
 */
import { clamp } from './phase';

/**
 * ICAO standard-atmosphere heights of the 850 and 700 hPa surfaces. The real heights move with the
 * weather by about ±150 m; fetching them would add two variables to every model's request, and the
 * error is small next to the 1,555 m between the levels.
 */
export const HEIGHT_850_HPA_M = 1457;
export const HEIGHT_700_HPA_M = 3012;
/** Below this 10 m speed the gust / speed ratio is noise. */
const GUST_FACTOR_MIN_WIND_KPH = 1;

export interface Uv {
  u: number;
  v: number;
}

export function toUv(kph: number, dirDeg: number): Uv {
  const rad = (dirDeg * Math.PI) / 180;
  return { u: -kph * Math.sin(rad), v: -kph * Math.cos(rad) };
}

/** Speed (km/h) and the direction it blows from, in [0, 360). */
export function fromUv({ u, v }: Uv): { kph: number; dirDeg: number } {
  const deg = (Math.atan2(-u, -v) * 180) / Math.PI;
  return { kph: Math.hypot(u, v), dirDeg: (deg + 360) % 360 };
}

export interface PressureLevelWind {
  wind850Kph: number | null;
  wind850DirDeg: number | null;
  wind700Kph: number | null;
  wind700DirDeg: number | null;
}

/** A model's 10 m wind. */
export interface SurfaceWind {
  windKph: number | null;
  gustKph: number | null;
}

export interface Wind {
  kph: number;
  /** Null when the model has no 10 m gust factor to scale by. */
  gustKph: number | null;
  dirDeg: number;
}

const uvOf = (kph: number | null, dirDeg: number | null) => (kph === null || dirDeg === null ? null : toUv(kph, dirDeg));

/**
 * A model's wind at a summit, where its 10 m wind (over terrain smoothed to the grid) runs far too
 * light: u/v interpolated linearly between 850 and 700 hPa by elevation, clamped to the two levels.
 * The gust is that speed times the model's 10 m gust factor. Null when a level the interpolation
 * needs is missing; a level with no weight (the point is at or past the other one) may be.
 */
export function summitWind(elevM: number, levels: PressureLevelWind, surface: SurfaceWind): Wind | null {
  const f = clamp((elevM - HEIGHT_850_HPA_M) / (HEIGHT_700_HPA_M - HEIGHT_850_HPA_M), 0, 1);
  const parts: [Uv | null, number][] = [
    [uvOf(levels.wind850Kph, levels.wind850DirDeg), 1 - f],
    [uvOf(levels.wind700Kph, levels.wind700DirDeg), f],
  ];
  const mixed: Uv = { u: 0, v: 0 };
  for (const [uv, weight] of parts) {
    if (weight === 0) continue;
    if (!uv) return null;
    mixed.u += weight * uv.u;
    mixed.v += weight * uv.v;
  }
  const { kph, dirDeg } = fromUv(mixed);
  return { kph, dirDeg, gustKph: summitGust(kph, surface) };
}

function summitGust(kph: number, { windKph, gustKph }: SurfaceWind): number | null {
  if (windKph === null || gustKph === null) return null;
  if (windKph < GUST_FACTOR_MIN_WIND_KPH) return Math.max(gustKph, kph);
  return kph * Math.max(1, gustKph / windKph);
}
