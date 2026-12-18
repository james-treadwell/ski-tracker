/**
 * Hourly at :45, once the latest hour has landed in AWDB: SNOTEL hourly readings for the last 48 h.
 * `?hours=` (1–192) widens the window, e.g. for a one-time 8-day backfill.
 */
import { z } from 'zod';
import { hourlyObservations } from '@/lib/jobs/ingest';
import { handleJob } from '@/lib/jobs/run';

export const maxDuration = 60;

const Hours = z.coerce.number().int().min(1).max(192).default(48);

export async function GET(req: Request) {
  const hours = Hours.safeParse(new URL(req.url).searchParams.get('hours') ?? undefined);
  if (!hours.success) return Response.json({ error: 'hours must be an integer from 1 to 192' }, { status: 400 });
  return handleJob(req, 'observations-hourly', () => hourlyObservations(hours.data));
}
