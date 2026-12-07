/**
 * Display formatting. Data is metric (cm, m); pages show US units (in, ft).
 */

export const CM_PER_IN = 2.54;
export const FT_PER_M = 3.28084;

export const cmToIn = (cm: number) => cm / CM_PER_IN;
export const mToFt = (m: number) => m * FT_PER_M;

export interface SnowRange {
  p10Cm: number;
  p50Cm: number;
  p90Cm: number;
}

/**
 * "likely 8 in (5–12)": P50 in whole inches, with the P10–P90 range when it differs from P50 once
 * rounded. Under half an inch reads "likely < 1 in", and a dry forecast "none expected".
 */
export function formatSnowRange({ p10Cm, p50Cm, p90Cm }: SnowRange): string {
  const [p10, p50, p90] = [p10Cm, p50Cm, p90Cm].map((cm) => Math.round(cmToIn(cm)));
  const range = p10 !== p50 || p90 !== p50 ? ` (${p10}–${p90})` : '';
  if (p50 >= 1) return `likely ${p50} in${range}`;
  if (p50Cm > 0 || p90 >= 1) return `likely < 1 in${range}`;
  return 'none expected';
}

/** Whole inches, e.g. "8 in"; "< 1 in" for a trace, "0 in" when dry. */
export function formatInches(cm: number): string {
  const inches = Math.round(cmToIn(cm));
  if (inches >= 1) return `${inches} in`;
  return cm > 0 ? '< 1 in' : '0 in';
}

const feet = (m: number) => Math.round(mToFt(m)).toLocaleString('en-US');

/** Elevation in feet with a thousands separator, e.g. "13,050 ft". */
export function formatFeet(m: number): string {
  return `${feet(m)} ft`;
}

/** An elevation span with one unit, e.g. "10,781–13,051 ft". */
export function formatFeetRange(fromM: number, toM: number): string {
  return `${feet(fromM)}–${feet(toM)} ft`;
}
