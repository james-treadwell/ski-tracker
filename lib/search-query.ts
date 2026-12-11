/** The search query, parsed the same way by the palette (to skip short queries) and /api/search. */

export const MIN_QUERY_LENGTH = 2;
export const MAX_QUERY_LENGTH = 64;

/** Lowercase words of letters and digits separated by single spaces, at least MIN_QUERY_LENGTH long. */
export type SearchQuery = string & { readonly __brand: 'SearchQuery' };

export interface SearchResult {
  slug: string;
  name: string;
  /** Two-letter state code. */
  state: string;
  /** The towns OpenSkiMap names for the resort, comma-separated, or null. */
  town: string | null;
  tracked: boolean;
}

/** The query to search for, or null when too short to search. Punctuation and case are dropped. */
export function parseSearchQuery(raw: string | null): SearchQuery | null {
  const words = (raw ?? '')
    .trim()
    .slice(0, MAX_QUERY_LENGTH)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const query = words.join(' ');
  return query.length >= MIN_QUERY_LENGTH ? (query as SearchQuery) : null;
}
