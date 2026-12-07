/**
 * Kuchera snow-to-liquid ratio.
 *
 *   SLR = 12 + 2(−2 − T_max)   if T_max > −2 °C
 *   SLR = 12 +  (−2 − T_max)   if T_max ≤ −2 °C
 *
 * T_max is the warmest temperature in the column the snow falls through (°C). Colder columns give
 * fluffier snow: −2 °C → 12:1, −10 °C → 20:1, 0 °C → 8:1.
 */

const PIVOT_C = -2;
const BASE_SLR = 12;

/**
 * Snow-to-liquid ratio for a column whose warmest temperature is `tMaxC`. Floored at 0: above +4 °C
 * the formula goes negative, which would turn liquid into negative snow.
 */
export function kucheraSlr(tMaxC: number): number {
  const slr = tMaxC > PIVOT_C ? BASE_SLR + 2 * (PIVOT_C - tMaxC) : BASE_SLR + (PIVOT_C - tMaxC);
  return Math.max(0, slr);
}
