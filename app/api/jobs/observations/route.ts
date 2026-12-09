/**
 * Daily, 9 AM MT: SNOTEL and avalanche danger, rollup, verification, prune; then alerts, including
 * the Open-Meteo budget (yesterday's total and today's so far).
 */
import { BUDGET_KEY, checkOpenMeteoBudget } from '@/lib/budget';
import { dailyObservations } from '@/lib/jobs/ingest';
import { handleJob } from '@/lib/jobs/run';

export const maxDuration = 60;

export async function GET(req: Request) {
  return handleJob(req, 'observations', dailyObservations, [{ key: BUDGET_KEY, check: checkOpenMeteoBudget }]);
}
