/**
 * NWS wind chill (the 2001 formula behind the NWS chart). It is defined only at or below 50 °F with wind of
 * at least 3 mph; outside that it is null, not the air temperature.
 */
import { cToF, fToC, kmToMi } from '../units';

export const WIND_CHILL_MAX_F = 50;
export const WIND_CHILL_MIN_MPH = 3;

/** °F from air temperature (°F) and sustained wind (mph), or null where the formula isn't valid. */
export function windChillF(tF: number, mph: number): number | null {
  if (tF > WIND_CHILL_MAX_F || mph < WIND_CHILL_MIN_MPH) return null;
  const v = mph ** 0.16;
  return 35.74 + 0.6215 * tF - 35.75 * v + 0.4275 * tF * v;
}

/** °C from air temperature (°C) and sustained wind (km/h), or null where the formula isn't valid. */
export function windChillC(c: number, kph: number): number | null {
  const f = windChillF(cToF(c), kmToMi(kph));
  return f === null ? null : fToC(f);
}
