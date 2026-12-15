/**
 * Print tonight's tier plan (lib/promotion.ts) from the database as it is. Always a dry run: reads the
 * database, writes nothing, stores no plan.
 *
 *   npm run promotions:plan    (= npx tsx --env-file=.env.local scripts/plan-promotions.ts)
 */
import { planPromotions, type TierPlan } from '../lib/promotion';

const n = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 1 });

function section<T extends { slug: string; name: string }>(title: string, rows: T[], detail: (r: T) => string): string[] {
  if (rows.length === 0) return [`${title}: none`];
  return [`${title} (${rows.length}):`, ...rows.map((r) => `  ${r.name} (${r.slug}), ${detail(r)}`)];
}

function format(plan: TierPlan): string {
  const views = (r: { views: number }) => `${r.views} view${r.views === 1 ? '' : 's'}`;
  return [
    `Tier plan for ${plan.day} UTC (dry run, nothing written)`,
    '',
    `Projected scheduled Open-Meteo calls/day, at ${n(plan.perResortCalls)} per tracked resort (target ${n(plan.target)}):`,
    `  now:   ${n(plan.projectedBefore)} for ${plan.trackedBefore} tracked`,
    `  after: ${n(plan.projectedAfter)} for ${plan.trackedAfter} tracked`,
    `  measured yesterday: ${plan.measuredYesterday === null ? 'unknown' : n(plan.measuredYesterday)}`,
    '',
    ...section('Promotions', plan.promotions, views),
    ...section('Demotions', plan.demotions, (r) => (r.lastViewed ? `last viewed ${r.lastViewed}` : 'never viewed')),
    ...section('Left out (no room)', plan.leftOut, views),
  ].join('\n');
}

planPromotions(new Date(), true)
  .then((plan) => console.log(format(plan)))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
