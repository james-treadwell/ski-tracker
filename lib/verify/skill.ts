/**
 * Verification summary over a rolling 30-day window: model_skill (MAE, bias, n per resort, model and
 * lead bucket) and each resort's bias ratio b_resort.
 *
 * Bias ratio = total observed ÷ total blended forecast over the window's cold days, clamped to
 * 0.7–1.5. blended_forecast only keeps the current blend, so the past blend is rebuilt per (resort,
 * init date, day) as the weighted mean of the models' daily SWE, with the weights the blend uses for
 * each model at that lead. Every cold day counts here, dry ones included: they add ~0 to both totals,
 * whereas skipping only some models' dry days would tilt the rebuilt blend wet.
 */
import { eq } from 'drizzle-orm';
import { db } from '../db/client';
import { isTracked, modelSkill, resorts } from '../db/schema';
import { type LeadBucket, STARTING_WEIGHTS } from '../blend/weights';
import { NEAR_ZERO_MM, type ScoredDay, scoreWindow } from './score';

export const SKILL_WINDOW_DAYS = 30;
export const BIAS_RATIO_MIN = 0.7;
export const BIAS_RATIO_MAX = 1.5;

const DAY_MS = 86_400_000;
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

export interface SkillRow {
  resortId: number;
  model: string;
  leadBucket: LeadBucket;
  maeMm: number;
  biasMm: number;
  n: number;
}

/** True when forecast and observed are both dry: such days would make every model look skilled. */
export const bothNearZero = (s: Pick<ScoredDay, 'forecastMm' | 'observedMm'>, nearZeroMm = NEAR_ZERO_MM) =>
  s.forecastMm < nearZeroMm && s.observedMm < nearZeroMm;

/** mae = avg(|err|), bias = avg(err), n = count, per (resort, model, lead bucket). */
export function skillRows(scored: readonly ScoredDay[]): SkillRow[] {
  const acc = new Map<string, { row: Omit<SkillRow, 'maeMm' | 'biasMm' | 'n'>; abs: number; sum: number; n: number }>();
  for (const s of scored) {
    const key = `${s.resortId}|${s.model}|${s.leadBucket}`;
    const a = acc.get(key) ?? { row: { resortId: s.resortId, model: s.model, leadBucket: s.leadBucket }, abs: 0, sum: 0, n: 0 };
    a.abs += Math.abs(s.errorMm);
    a.sum += s.errorMm;
    a.n += 1;
    acc.set(key, a);
  }
  return [...acc.values()].map((a) => ({ ...a.row, maeMm: a.abs / a.n, biasMm: a.sum / a.n, n: a.n }));
}

export const clampBiasRatio = (r: number) => Math.min(BIAS_RATIO_MAX, Math.max(BIAS_RATIO_MIN, r));

/** The blend's starting weight for a model at a lead bucket; 0 for models it doesn't use. */
export const startingWeight = (model: string, bucket: LeadBucket): number =>
  (STARTING_WEIGHTS as Record<string, Record<LeadBucket, number> | undefined>)[model]?.[bucket] ?? 0;

/**
 * b_resort for every resort with a blended total above zero: Σ observed ÷ Σ rebuilt blend, clamped.
 * Each (resort, init date, day) is one blended forecast against that day's observation.
 */
export function biasRatios(
  pairs: readonly ScoredDay[],
  weightOf: (model: string, bucket: LeadBucket) => number = startingWeight,
  nearZeroMm = NEAR_ZERO_MM,
): Map<number, number> {
  const blends = new Map<string, { resortId: number; observedMm: number; wSum: number; fSum: number }>();
  for (const p of pairs) {
    const w = weightOf(p.model, p.leadBucket);
    if (!(w > 0)) continue;
    const key = `${p.resortId}|${p.initDate}|${p.validDate}`;
    const b = blends.get(key) ?? { resortId: p.resortId, observedMm: p.observedMm, wSum: 0, fSum: 0 };
    b.wSum += w;
    b.fSum += w * p.forecastMm;
    blends.set(key, b);
  }

  const totals = new Map<number, { observed: number; blended: number }>();
  for (const b of blends.values()) {
    const t = totals.get(b.resortId) ?? { observed: 0, blended: 0 };
    t.observed += b.observedMm;
    t.blended += b.fSum / b.wSum;
    totals.set(b.resortId, t);
  }

  const out = new Map<number, number>();
  // A window the blend called dry has no ratio to speak of, however much fell.
  for (const [resortId, t] of totals) if (t.blended >= nearZeroMm) out.set(resortId, clampBiasRatio(t.observed / t.blended));
  return out;
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/**
 * Score the 30 SNOTEL days ending yesterday (UTC), replace model_skill for that window end, and set
 * every tracked resort's bias_ratio (null where there's no data). One transaction. Returns skill rows written.
 */
export async function writeSkill(now = new Date()): Promise<number> {
  const windowEnd = addDays(now.toISOString().slice(0, 10), -1);
  const from = addDays(windowEnd, -(SKILL_WINDOW_DAYS - 1));

  const pairs = await scoreWindow(from, windowEnd, 0);
  const rows = skillRows(pairs.filter((p) => !bothNearZero(p)));
  const ratios = biasRatios(pairs);
  const all = await db.select({ id: resorts.id }).from(resorts).where(isTracked);

  await db.batch([
    db.delete(modelSkill).where(eq(modelSkill.windowEnd, windowEnd)),
    ...(rows.length ? [db.insert(modelSkill).values(rows.map((r) => ({ ...r, windowEnd })))] : []),
    ...all.map((r) => db.update(resorts).set({ biasRatio: ratios.get(r.id) ?? null }).where(eq(resorts.id, r.id))),
  ]);
  return rows.length;
}
