/** Every 6 h, ~4 h after 00/06/12/18Z: GFS, ECMWF IFS, ICON, GEM to 10 days + NBM to 11 days. */
import { globalModels } from '@/lib/jobs/ingest';
import { handleJob } from '@/lib/jobs/run';

export const maxDuration = 60;

export async function GET(req: Request) {
  return handleJob(req, 'global', globalModels);
}
