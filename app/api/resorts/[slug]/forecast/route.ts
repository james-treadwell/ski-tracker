import { getResortForecast, isSlug } from '@/lib/queries';

/** The blend for each band: hourly rows for 72 h and 24h … 10d totals with P10/P50/P90. */
export async function GET(_req: Request, ctx: RouteContext<'/api/resorts/[slug]/forecast'>) {
  const { slug } = await ctx.params;
  const data = isSlug(slug) ? await getResortForecast(slug) : null;
  if (!data) return Response.json({ error: `unknown resort "${slug}"` }, { status: 404 });
  return Response.json(data);
}
