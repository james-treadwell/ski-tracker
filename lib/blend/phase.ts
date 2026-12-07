/**
 * Precipitation phase from the snow level.
 *
 *   f_snow = clamp((z_point − (z_snow − 150)) / 300, 0, 1)
 *
 * All snow 150 m or more above the snow level, all rain 150 m or more below it, linear across the
 * 300 m transition band centred on the snow level.
 */

/** Half-width of the rain/snow transition band around the snow level, in metres. */
export const TRANSITION_HALF_WIDTH_M = 150;

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Fraction (0–1) of precipitation falling as snow at `elevM`, given the snow level `snowLevelM`. */
export function snowFraction(elevM: number, snowLevelM: number): number {
  return clamp((elevM - (snowLevelM - TRANSITION_HALF_WIDTH_M)) / (2 * TRANSITION_HALF_WIDTH_M), 0, 1);
}

// ---------------------------------------------------------------------------
// Snow level inputs. Only GFS, HRRR and ICON report a freezing level, and ECMWF and NBM have no
// 700 hPa temperature, so both fall back to the point's own (elevation-downscaled) 2 m temperature.
// ⚠️ Assumed rules, not from the algorithm section: confirm or replace.
// ---------------------------------------------------------------------------

/** Snow level sits this far below the freezing level (melting layer depth). */
export const SNOW_LEVEL_BELOW_FREEZING_M = 300;
/** Standard-atmosphere lapse rate, °C per metre. */
export const LAPSE_RATE_C_PER_M = 0.0065;
/** Approximate height of the 700 hPa surface over Colorado, metres. */
export const P700_HEIGHT_M = 3000;

/** Freezing level implied by a temperature at an elevation, assuming the standard lapse rate. */
export function freezingLevelFromTemp(elevM: number, tempC: number): number {
  return elevM + tempC / LAPSE_RATE_C_PER_M;
}

/** Snow level from the freezing level. */
export function snowLevelFromFreezingLevel(freezingLevelM: number): number {
  return freezingLevelM - SNOW_LEVEL_BELOW_FREEZING_M;
}

/**
 * Snow level for one model-hour at a point: from the model's freezing level when it has one, else
 * from the point's 2 m temperature. Null when neither is available.
 */
export function snowLevelM(elevM: number, freezingLevelM: number | null, tempC: number | null): number | null {
  if (freezingLevelM !== null) return snowLevelFromFreezingLevel(freezingLevelM);
  if (tempC !== null) return snowLevelFromFreezingLevel(freezingLevelFromTemp(elevM, tempC));
  return null;
}

/**
 * Warmest temperature in the column snow falls through to reach the point (Kuchera's T_max): the
 * point's 2 m temperature, or the 700 hPa temperature if that level is above the point and warmer
 * (a warm nose aloft). 850 hPa (~1,500 m) is below every Colorado resort, so it never counts.
 */
export function columnMaxTempC(elevM: number, tempC: number | null, t700C: number | null): number | null {
  if (tempC === null) return null;
  return t700C !== null && elevM < P700_HEIGHT_M ? Math.max(tempC, t700C) : tempC;
}
