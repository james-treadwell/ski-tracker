/** Every 6 h: ECMWF / GFS / GEM ensemble SWE percentiles at the mid point of each resort. */
import { ensemble } from '@/lib/jobs/ingest';
import { handleJob } from '@/lib/jobs/run';

export const maxDuration = 60;

export async function GET(req: Request) {
  return handleJob(req, 'ensemble', ensemble);
}
