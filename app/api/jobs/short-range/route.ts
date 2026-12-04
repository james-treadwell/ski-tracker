/** Hourly at :20: HRRR + NBM for the next 48 h at every point. */
import { shortRange } from '@/lib/jobs/ingest';
import { handleJob } from '@/lib/jobs/run';

export const maxDuration = 60;

export async function GET(req: Request) {
  return handleJob(req, 'short-range', shortRange);
}
