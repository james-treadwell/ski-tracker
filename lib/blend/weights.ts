/**
 * Starting blend weights by model and lead time: w_{m,L}.
 *
 * These apply until verification has enough history to set weights from model_skill. Lead buckets
 * match model_skill.lead_bucket. A weight of 0 means the model doesn't reach that lead (HRRR ~48 h,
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
