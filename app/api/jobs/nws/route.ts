/** Every 3 h: NWS gridpoint snowfallAmount per resort + latest AFD per office. */
import { nws } from '@/lib/jobs/ingest';
import { handleJob } from '@/lib/jobs/run';

export const maxDuration = 60;

export async function GET(req: Request) {
  return handleJob(req, 'nws', nws);
}
