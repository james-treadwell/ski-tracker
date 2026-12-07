/**
 * Sum an hourly series into consecutive windows (24 h, 48 h, 72 h, 5 d, 10 d), and label a period's
 * confidence from its range and how well the models agree.
 *
 * Use it on quantities that add up over time (QPF, blended SWE, P50 snow). Percentiles don't add:
 * aggregate the blended SWE and the ensemble percentiles' inputs, then apply the P10/P90 ratios to
 * the window totals.
 */

/**
 * Totals of consecutive, non-overlapping `windowHours`-long windows, starting at hourly[0]. A
 * trailing window shorter than `windowHours` is dropped so a period is never reported short.
 */
export function aggregate(hourly: readonly number[], windowHours: number): number[] {
  if (!Number.isInteger(windowHours) || windowHours < 1) throw new Error(`windowHours must be a positive integer, got ${windowHours}`);
  const out: number[] = [];
  for (let start = 0; start + windowHours <= hourly.length; start += windowHours) {
    let sum = 0;
    for (let i = start; i < start + windowHours; i++) sum += hourly[i];
    out.push(sum);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Confidence
// ---------------------------------------------------------------------------

export type ConfidenceLabel = 'high' | 'medium' | 'low';

/**
 * ⚠️ PLACEHOLDER THRESHOLDS: the algorithm section doesn't give any yet; replace with its values.
 * High needs both measures tight; either one past its low threshold makes it low.
 */
export const CONFIDENCE_THRESHOLDS = {
  /** (P90 − P10) / P50 */
  spread: { high: 1.0, low: 2.0 },
  /** Coefficient of variation of the models' totals. */
  disagreement: { high: 0.3, low: 0.6 },
} as const;
/** Below this snow (cm) or SWE (mm), a total counts as dry for the ratios below. */
export const DRY = 0.5;

/**
 * Relative range (P90 − P10) / P50. When P50 is dry: 0 if P90 is too (a confident dry forecast),
 * Infinity if it isn't (a long wet tail on a dry middle). Null without a range (no ensemble).
 */
export function relativeSpread(p10: number, p50: number, p90: number, hasRange = true): number | null {
  if (!hasRange) return null;
  if (p50 < DRY) return p90 < DRY ? 0 : Infinity;
  return Math.max(0, p90 - p10) / p50;
}

/**
 * Model disagreement: the coefficient of variation (population SD ÷ mean) of each model's own total
 * for the period. 0 = identical; 0 when every model is dry. Null with fewer than two models.
 */
export function modelDisagreement(totals: readonly number[]): number | null {
  const xs = totals.filter(Number.isFinite);
  if (xs.length < 2) return null;
  const mean = xs.reduce((a, x) => a + x, 0) / xs.length;
  if (mean < DRY) return 0;
  const variance = xs.reduce((a, x) => a + (x - mean) ** 2, 0) / xs.length;
  return Math.sqrt(variance) / mean;
}

/** high / medium / low from whichever measures exist; null if neither does. */
export function confidenceLabel(spread: number | null, disagreement: number | null): ConfidenceLabel | null {
  const t = CONFIDENCE_THRESHOLDS;
  const measures: [number, { high: number; low: number }][] = [];
  if (spread !== null) measures.push([spread, t.spread]);
  if (disagreement !== null) measures.push([disagreement, t.disagreement]);
  if (measures.length === 0) return null;
  if (measures.some(([v, th]) => v > th.low)) return 'low';
  if (measures.every(([v, th]) => v <= th.high)) return 'high';
  return 'medium';
}
