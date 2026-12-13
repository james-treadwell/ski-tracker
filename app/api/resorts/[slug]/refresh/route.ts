/**
 * Called once by every resort page view (components/forecast-refresh.tsx): counts the view, and
 * refreshes an on-demand resort's forecast if it's stale (lib/on-demand.ts). `?retry=1` marks the
 * page's own retry after "pending", which isn't another view.
 */
import { sql } from 'drizzle-orm';
import { revalidateTag } from 'next/cache';
import { db } from '@/lib/db/client';
import { resorts, resortViews } from '@/lib/db/schema';
import type { RefreshResponse } from '@/lib/forecast-refresh';
import { refreshResort } from '@/lib/on-demand';
import { forecastTag, isSlug } from '@/lib/queries';

export const maxDuration = 60;

/** Add `views` to the resort's count for today (UTC); false if no resort has that slug. */
async function recordView(slug: string, views: 0 | 1, now: Date): Promise<boolean> {
  const { rows } = await db.execute(sql`
    INSERT INTO ${resortViews} AS v (resort_id, day, views)
    SELECT ${resorts.id}, ${now.toISOString().slice(0, 10)}::date, ${views}::int FROM ${resorts} WHERE ${resorts.slug} = ${slug}
    ON CONFLICT (resort_id, day) DO UPDATE SET views = v.views + excluded.views
    RETURNING v.resort_id
  `);
  return rows.length === 1;
}

export async function POST(req: Request, ctx: RouteContext<'/api/resorts/[slug]/refresh'>) {
  const { slug } = await ctx.params;
  const now = new Date();
  const retry = new URL(req.url).searchParams.get('retry') === '1';
  if (!isSlug(slug) || !(await recordView(slug, retry ? 0 : 1, now))) {
    return Response.json({ error: `unknown resort "${slug}"` }, { status: 404 });
  }

  const result = await refreshResort(slug, undefined, now);
  // A tracked resort: the scheduled jobs keep it current.
  if (!result) return Response.json({ status: 'fresh', asOf: null } satisfies RefreshResponse);
  // { expire: 0 }: route handlers can't use updateTag, and the page's router.refresh() must see the new blend.
  if (result.status === 'refreshed') revalidateTag(forecastTag(slug), { expire: 0 });
  return Response.json({ status: result.status, asOf: result.asOf?.toISOString() ?? null } satisfies RefreshResponse);
}
