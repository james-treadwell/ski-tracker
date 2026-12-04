/** Daily, 9 AM MT: SNOTEL daily values and pruning of raw hourly rows older than 48 h. */
import { dailyObservations } from '@/lib/jobs/ingest';
import { handleJob } from '@/lib/jobs/run';

export const maxDuration = 60;

export async function GET(req: Request) {
  return handleJob(req, 'observations', dailyObservations);
}
