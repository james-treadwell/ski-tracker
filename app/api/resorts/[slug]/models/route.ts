import { getResortModels, isSlug } from '@/lib/queries';

/** Each model's own totals per band, the blend weights, verification scores and ensemble windows. */
export async function GET(_req: Request, ctx: RouteContext<'/api/resorts/[slug]/models'>) {
  const { slug } = await ctx.params;
  const data = isSlug(slug) ? await getResortModels(slug) : null;
  if (!data) return Response.json({ error: `unknown resort "${slug}"` }, { status: 404 });
  return Response.json(data);
}
