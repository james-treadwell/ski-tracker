/**
 * Starting blend weights by model and lead time: w_{m,L}.
 *
 * These are the priors: skillWeights() moves away from them as model_skill builds up history. Lead
 * buckets match model_skill.lead_bucket. A weight of 0 means the model doesn't reach that lead (HRRR ~48 h,
 * ICON ~7.5 days) or isn't used.
 *
 * ⚠️ PLACEHOLDER VALUES: replace with the starting weights table from the algorithm section.
 */
import type { ForecastModel } from '../sources/openMeteo';

export type LeadBucket = 'd1' | 'd2-3' | 'd4-7' | 'd8-10';

/** Upper edge (exclusive) of each lead bucket, in hours after model init. */
const BUCKET_EDGES_H: [LeadBucket, number][] = [
  ['d1', 24],
  ['d2-3', 72],
  ['d4-7', 168],
  ['d8-10', 240],
];

export const STARTING_WEIGHTS: Record<ForecastModel, Record<LeadBucket, number>> = {
  hrrr: { d1: 3, 'd2-3': 1, 'd4-7': 0, 'd8-10': 0 },
  nbm: { d1: 2, 'd2-3': 2, 'd4-7': 1.5, 'd8-10': 1 },
  ecmwf: { d1: 2, 'd2-3': 2, 'd4-7': 2, 'd8-10': 2 },
  gfs: { d1: 1, 'd2-3': 1, 'd4-7': 1, 'd8-10': 1 },
  icon: { d1: 1, 'd2-3': 1, 'd4-7': 1, 'd8-10': 0 },
  gem: { d1: 1, 'd2-3': 1, 'd4-7': 1, 'd8-10': 1 },
};

/** Lead bucket for a lead time in hours, or null beyond 10 days (and for negative leads). */
export function leadBucket(leadHours: number): LeadBucket | null {
  if (!(leadHours >= 0)) return null;
  for (const [bucket, edge] of BUCKET_EDGES_H) if (leadHours < edge) return bucket;
  return null;
}

/** Starting weight for `model` at `leadHours` after its init; 0 outside the 10-day range. */
export function weightsFor(model: ForecastModel, leadHours: number): number {
  const bucket = leadBucket(leadHours);
  return bucket ? STARTING_WEIGHTS[model][bucket] : 0;
}

// ---------------------------------------------------------------------------
// Skill-based weights
// ---------------------------------------------------------------------------

/** With n scored days, a model's weight moves n / (n + SHRINKAGE_N) of the way from prior to skill. */
export const SHRINKAGE_N = 15;

export type ModelWeights = Partial<Record<ForecastModel, number>>;
export interface ModelSkillStat {
  maeMm: number;
  n: number;
}

/**
 * Weights for one lead bucket from the priors and model_skill:
 *
 *   s_m = prior_m / (mae_m + 1), normalized
 *   w_m = prior_m + n_m / (n_m + 15) · (s_m − prior_m), renormalized
 *
 * Normalized to the priors' total rather than 1: the blend divides by Σw, so only ratios matter, and
 * this way n = 0 gives the priors back exactly. A model with no skill row has n = 0 and, for the
 * skill step, the prior-weighted mean MAE of the others, so it neither gains nor loses on its own.
 * A prior of 0 stays 0.
 */
export function skillWeights(prior: ModelWeights, skill: Partial<Record<ForecastModel, ModelSkillStat>>): ModelWeights {
  const models = (Object.keys(prior) as ForecastModel[]).filter((m) => (prior[m] ?? 0) > 0);
  const total = models.reduce((a, m) => a + prior[m]!, 0);
  const scored = models.filter((m) => skill[m] && Number.isFinite(skill[m]!.maeMm) && skill[m]!.n > 0);
  if (!(total > 0) || scored.length === 0) return { ...prior };

  const scoredPrior = scored.reduce((a, m) => a + prior[m]!, 0);
  const meanMae = scored.reduce((a, m) => a + prior[m]! * skill[m]!.maeMm, 0) / scoredPrior;
  const maeOf = (m: ForecastModel) => (scored.includes(m) ? skill[m]!.maeMm : meanMae);

  const raw = models.map((m) => prior[m]! / (Math.max(0, maeOf(m)) + 1));
  const rawSum = raw.reduce((a, x) => a + x, 0);
  const shrunk = models.map((m, i) => {
    const n = scored.includes(m) ? skill[m]!.n : 0;
    const k = n / (n + SHRINKAGE_N);
    const s = (raw[i] / rawSum) * total;
    return prior[m]! + k * (s - prior[m]!);
  });
  const shrunkSum = shrunk.reduce((a, x) => a + x, 0);

  const out: ModelWeights = { ...prior };
  models.forEach((m, i) => (out[m] = (shrunk[i] * total) / shrunkSum));
  return out;
}

export interface SkillRow {
  model: string;
  leadBucket: LeadBucket;
  maeMm: number;
  n: number;
}

/** skillWeights() for every lead bucket from one resort's model_skill rows, with the starting weights as priors. */
export function skillWeightsByBucket(rows: readonly SkillRow[]): Record<LeadBucket, ModelWeights> {
  const out = {} as Record<LeadBucket, ModelWeights>;
  for (const [bucket] of BUCKET_EDGES_H) {
    const prior: ModelWeights = {};
    for (const m of Object.keys(STARTING_WEIGHTS) as ForecastModel[]) prior[m] = STARTING_WEIGHTS[m][bucket];
    const skill: Partial<Record<ForecastModel, ModelSkillStat>> = {};
    for (const r of rows) if (r.leadBucket === bucket && r.model in prior) skill[r.model as ForecastModel] = { maeMm: r.maeMm, n: r.n };
    out[bucket] = skillWeights(prior, skill);
  }
  return out;
}

/** weightFor() for the blend from one resort's model_skill rows; the starting weights where there are none. */
export function skillWeightsFor(rows: readonly SkillRow[]): (model: ForecastModel, leadHours: number) => number {
  const byBucket = skillWeightsByBucket(rows);
  return (model, leadHours) => {
    const bucket = leadBucket(leadHours);
    return bucket ? (byBucket[bucket][model] ?? 0) : 0;
  };
}
