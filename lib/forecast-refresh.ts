/**
 * What the resort page and POST /api/resorts/[slug]/refresh share about on-demand refreshes.
 * Client-safe: no database imports.
 */

/**
 * How long an on-demand resort's forecast counts as current. The global models (GFS, ECMWF, ICON,
 * GEM) and the ensembles run every 6 h, so refreshing sooner mostly re-buys the same runs; only HRRR
 * and NBM's hourly updates would be missed.
 */
export const FORECAST_FRESH_MS = 6 * 3_600_000;

export const isFresh = (asOf: Date | null, now: Date) => asOf !== null && now.getTime() - asOf.getTime() < FORECAST_FRESH_MS;

/**
 * - refreshed: fetched and blended just now.
 * - fresh: the stored forecast is current; nothing fetched.
 * - pending: another request's refresh of this resort is in flight (or failed in the last few minutes).
 * - deferred: today's on-demand share of the Open-Meteo budget is used up; nothing fetched.
 */
export type RefreshStatus = 'refreshed' | 'fresh' | 'pending' | 'deferred';

/** The route's JSON body. asOf: when the stored forecast was blended (ISO 8601), or null if there is none. */
export interface RefreshResponse {
  status: RefreshStatus;
  asOf: string | null;
}
