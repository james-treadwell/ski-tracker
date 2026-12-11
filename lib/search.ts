/**
 * Resort search by name or nearby town, tolerating typos, ranked in one query with pg_trgm.
 *
 * A result's rank is, in order:
 *   0. a word of its name starts with the query ("jackson" → Jackson Hole Mountain Resort)
 *   1. a word of its town starts with the query ("jackson" → Snow King Mountain, in Jackson)
 *   2. its name is similar to the query ("mamoth" → Mammoth Mountain), most similar first
 *   3. its town is similar to the query, most similar first
 * then larger vertical, then slug. An exact town outranks a misspelt name, so "teton village" finds
 * Jackson Hole before Welch Village.
 */
import { sql } from 'drizzle-orm';

export const MIN_QUERY_LENGTH = 2;
export const MAX_QUERY_LENGTH = 64;
export const SEARCH_LIMIT = 10;

/**
 * strict_word_similarity a name or town needs to count as a typo match. Over 856 one-letter typos of
 * the 503 resorts' names, 0.25 ranks the intended resort first 98.8% of the time; the operator's
 * default of 0.5 does so 49.3% of the time.
 */
const FUZZY_THRESHOLD = 0.25;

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

/** Run in the same transaction as searchSql: sets the threshold of the <<% operator it filters with. */
export const setFuzzyThreshold = sql`SELECT set_config('pg_trgm.strict_word_similarity_threshold', ${String(FUZZY_THRESHOLD)}, true)`;

/**
 * Up to SEARCH_LIMIT resorts as SearchResult rows, best first. The WHERE clause uses only trigram
 * operators, so the GIN indexes on name and aliases narrow the rows; every word prefix also passes
 * <%, whose threshold (0.6) a prefix of two or more letters always meets.
 */
export function searchSql(query: SearchQuery) {
  const wordPrefix = `% ${query}%`;
  return sql`
    WITH matches AS (
      SELECT slug, name, state, aliases, tier,
        summit_elev_m - base_elev_m AS vertical,
        CASE
          WHEN ' ' || regexp_replace(lower(name), '[^[:alnum:]]+', ' ', 'g') LIKE ${wordPrefix} THEN 0
          WHEN ' ' || regexp_replace(lower(aliases), '[^[:alnum:]]+', ' ', 'g') LIKE ${wordPrefix} THEN 1
          WHEN ${query} <<% name THEN 2
          WHEN ${query} <<% aliases THEN 3
        END AS match_rank,
        strict_word_similarity(${query}, name) AS name_similarity,
        strict_word_similarity(${query}, aliases) AS town_similarity
      FROM resorts
      WHERE ${query} <% name OR ${query} <<% name OR ${query} <% aliases OR ${query} <<% aliases
    )
    SELECT slug, name, state, NULLIF(aliases, '') AS town, tier = 'tracked' AS tracked
    FROM matches
    WHERE match_rank IS NOT NULL
    ORDER BY match_rank,
      CASE match_rank WHEN 2 THEN name_similarity WHEN 3 THEN town_similarity END DESC NULLS FIRST,
      vertical DESC,
      slug
    LIMIT ${SEARCH_LIMIT}`;
}
