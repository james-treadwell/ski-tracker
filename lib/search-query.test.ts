import { describe, expect, it } from 'vitest';
import { MAX_QUERY_LENGTH, parseSearchQuery } from './search-query';

describe('parseSearchQuery', () => {
  it('trims and lowercases the query', () => {
    expect(parseSearchQuery('  Mamoth ')).toBe('mamoth');
  });

  it('turns punctuation into single spaces between words', () => {
    expect(parseSearchQuery('St. Louis--Ski  Hill')).toBe('st louis ski hill');
  });

  it('drops LIKE wildcards, so they match nothing special', () => {
    expect(parseSearchQuery('50%_off')).toBe('50 off');
  });

  it('keeps letters outside ASCII', () => {
    expect(parseSearchQuery('Montréal')).toBe('montréal');
  });

  it('caps a long query', () => {
    expect(parseSearchQuery(`  ${'a'.repeat(500)}`)).toBe('a'.repeat(MAX_QUERY_LENGTH));
  });

  it('accepts a two-letter query', () => {
    expect(parseSearchQuery('pa')).toBe('pa');
  });

  it('returns null for a query under two letters, missing, blank or only punctuation', () => {
    for (const raw of [null, '', '   ', 'v', ' v ', '--', '. ,']) expect(parseSearchQuery(raw)).toBeNull();
  });
});
