import type { NextRequest } from 'next/server';
import { db } from '@/lib/db/client';
import { searchSql, setFuzzyThreshold } from '@/lib/search';
import { parseSearchQuery, type SearchResult } from '@/lib/search-query';

/**
 * Results for a query are the same for everyone and change only when the importer runs, so the CDN
 * serves a repeat query for 5 minutes, then serves it stale for up to a day while refetching it.
 */
const CACHE_CONTROL = 'public, s-maxage=300, stale-while-revalidate=86400';

/** GET /api/search?q=… → { results: SearchResult[] }: up to 10 resorts matching a name or town, best first. */
export async function GET(request: NextRequest) {
  const query = parseSearchQuery(request.nextUrl.searchParams.get('q'));
  if (!query) return Response.json({ results: [] }, { headers: { 'Cache-Control': CACHE_CONTROL } });

  const start = performance.now();
  // One HTTP round trip and one transaction, so the threshold applies to the search.
  const [, { rows }] = await db.batch([
    db.execute(setFuzzyThreshold),
    db.execute<SearchResult & Record<string, unknown>>(searchSql(query)),
  ]);
  const dbMs = performance.now() - start;

  return Response.json(
    { results: rows },
    { headers: { 'Cache-Control': CACHE_CONTROL, 'Server-Timing': `db;dur=${dbMs.toFixed(1)}` } },
  );
}
