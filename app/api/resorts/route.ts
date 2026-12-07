import { getResorts } from '@/lib/queries';

/** Every resort with each band's blended totals (24h … 10d). */
export async function GET() {
  return Response.json(await getResorts());
}
