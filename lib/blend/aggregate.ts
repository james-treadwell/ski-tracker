/**
 * Sum an hourly series into consecutive windows (24 h, 48 h, 72 h, 5 d, 10 d).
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
