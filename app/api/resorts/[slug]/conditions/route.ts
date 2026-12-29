import { getResortConditions, isSlug } from '@/lib/queries';

/** Base and summit now, past snow, SNOTEL stations with the last 14 days, resort reports and avalanche danger. */
export async function GET(_req: Request, ctx: RouteContext<'/api/resorts/[slug]/conditions'>) {
  const { slug } = await ctx.params;
  const data = isSlug(slug) ? await getResortConditions(slug) : null;
  if (!data) return Response.json({ error: `unknown resort "${slug}"` }, { status: 404 });
  return Response.json(data);
}
