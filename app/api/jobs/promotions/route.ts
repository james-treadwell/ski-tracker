/**
 * Nightly, 2:30 AM MT: plan which resorts are tracked from the last 14 days of page views
 * (lib/promotion.ts) and store the plan. A dry run unless TIER_PROMOTION_MODE=apply.
 */
import { handleJob, trackRun } from '@/lib/jobs/run';
import { runPromotions } from '@/lib/promotion';

export const maxDuration = 60;

export async function GET(req: Request) {
  return handleJob(req, 'promotions', async () => [
    await trackRun({ source: 'promotions' }, async () => {
      const plan = await runPromotions(new Date());
      return { rows: plan.promotions.length + plan.demotions.length };
    }),
  ]);
}
