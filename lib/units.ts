/**
 * Display units. Data is stored and served metric (cm, mm, m, °C, km, km/h); pages convert only when
 * rendering, in the reader's choice of units. US units are the default.
 */

export type Units = 'us' | 'metric';
export const UNITS: readonly Units[] = ['us', 'metric'];
export const DEFAULT_UNITS: Units = 'us';
/** Cookie holding the reader's choice; read by server components, set by the setUnits action. */
export const UNITS_COOKIE = 'units';

/** A cookie value as Units; anything unknown falls back to the default. */
export const parseUnits = (value: string | undefined | null): Units =>
  value === 'metric' || value === 'us' ? value : DEFAULT_UNITS;

export const CM_PER_IN = 2.54;
export const MM_PER_IN = 25.4;
export const FT_PER_M = 3.28084;
export const KM_PER_MI = 1.609344;

export const cmToIn = (cm: number) => cm / CM_PER_IN;
export const mmToIn = (mm: number) => mm / MM_PER_IN;
export const mToFt = (m: number) => m * FT_PER_M;
export const cToF = (c: number) => (c * 9) / 5 + 32;
export const fToC = (f: number) => ((f - 32) * 5) / 9;
export const kmToMi = (km: number) => km / KM_PER_MI;

/** Unit labels per quantity. */
export const UNIT_LABEL = {
  snow: { us: 'in', metric: 'cm' },
  precip: { us: 'in', metric: 'mm' },
  elevation: { us: 'ft', metric: 'm' },
  temp: { us: '°F', metric: '°C' },
  distance: { us: 'mi', metric: 'km' },
  speed: { us: 'mph', metric: 'km/h' },
} as const satisfies Record<string, Record<Units, string>>;

/** Values in the display unit, from the stored metric value. */
export const toDisplay = {
  snow: (cm: number, units: Units) => (units === 'us' ? cmToIn(cm) : cm),
  precip: (mm: number, units: Units) => (units === 'us' ? mmToIn(mm) : mm),
  elevation: (m: number, units: Units) => (units === 'us' ? mToFt(m) : m),
  temp: (c: number, units: Units) => (units === 'us' ? cToF(c) : c),
  distance: (km: number, units: Units) => (units === 'us' ? kmToMi(km) : km),
  speed: (kph: number, units: Units) => (units === 'us' ? kmToMi(kph) : kph),
};
