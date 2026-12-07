/**
 * Weighted multi-model blend and the snow percentiles built from it.
 *
 *   SWE_blend = Σ_m w_{m,L} · f_snow,m · QPF_m  /  Σ_m w_{m,L}
 *
 *   Snow_P50     = SWE_blend × SLR × b_resort
 *   Snow_P10,P90 = Snow_P50 × SWE^ens_P10,P90 / SWE^ens_P50
 */

import type { ForecastModel } from '../sources/openMeteo';

/** One model's contribution for one point and period. */
export interface BlendMember {
  model: ForecastModel;
  /** Liquid precipitation, mm. */
  qpfMm: number;
  /** Fraction falling as snow (0–1), from snowFraction(). */
  snowFraction: number;
}

/** w_{m,L} for each model at this lead, from weightsFor() or model_skill. Missing = 0. */
export type BlendWeights = Partial<Record<ForecastModel, number>>;

/**
 * Weighted snow-phase SWE (mm). Models with weight 0 (or none) or non-finite inputs are left out of
 * both sums, so a model that doesn't reach this lead can't drag the mean toward zero. Null if no
 * model is left.
 */
export function blendSwe(members: readonly BlendMember[], weights: BlendWeights): number | null {
  let num = 0;
  let den = 0;
  for (const { model, qpfMm, snowFraction } of members) {
    const w = weights[model] ?? 0;
    if (!(w > 0) || !Number.isFinite(qpfMm) || !Number.isFinite(snowFraction)) continue;
    num += w * snowFraction * qpfMm;
    den += w;
  }
  return den > 0 ? num / den : null;
}

/** Ensemble SWE percentiles (mm) for the same point and period. */
export interface EnsembleSwe {
  p10: number;
  p50: number;
  p90: number;
}

export interface SnowPercentiles {
  p10Cm: number;
  p50Cm: number;
  p90Cm: number;
  /** "ratio" per the formula; "additive" when the ensemble median is too dry to divide by. */
  spread: 'ratio' | 'additive' | 'none';
}

/** Below this ensemble median (mm) the P10/P90 ratios blow up, so the spread is added instead. */
export const MIN_ENSEMBLE_P50_MM = 0.25;

/**
 * Snow depth percentiles (cm) from the blended SWE (mm), the snow-to-liquid ratio and the resort's
 * bias ratio b_resort (1 = no correction).
 *
 * P10/P90 use the ensemble's P10/P50 and P90/P50 ratios. When the ensemble median is near zero but
 * the blend isn't, those ratios are meaningless; the ensemble's P10–P50 and P50–P90 gaps (mm) are
 * converted to snow and added instead. Without an ensemble, all three equal P50.
 */
export function snowPercentiles(
  sweBlendMm: number,
  slr: number,
  biasRatio = 1,
  ens?: EnsembleSwe,
): SnowPercentiles {
  const mmToCm = (mm: number) => (mm * slr * biasRatio) / 10; // SWE mm × SLR = snow mm
  const p50Cm = mmToCm(sweBlendMm);
  if (!ens) return { p10Cm: p50Cm, p50Cm, p90Cm: p50Cm, spread: 'none' };

  if (ens.p50 >= MIN_ENSEMBLE_P50_MM) {
    return { p10Cm: p50Cm * (ens.p10 / ens.p50), p50Cm, p90Cm: p50Cm * (ens.p90 / ens.p50), spread: 'ratio' };
  }
  return {
    p10Cm: Math.max(0, p50Cm - mmToCm(ens.p50 - ens.p10)),
    p50Cm,
    p90Cm: p50Cm + mmToCm(ens.p90 - ens.p50),
    spread: 'additive',
  };
}
