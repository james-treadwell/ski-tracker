import { describe, expect, it } from 'vitest';
import { isSlug } from './queries';
import { allocateSlugs, slugify } from './slugs';

describe('slugify', () => {
  it('lowercases, drops accents and apostrophes, and joins words with hyphens', () => {
    expect(slugify("Bear's Den & Ski Área")).toBe('bears-den-and-ski-area');
    expect(slugify('  Mt. Bachelor (Oregon) ')).toBe('mt-bachelor-oregon');
  });

  it('always yields a slug the resort routes accept, or nothing', () => {
    for (const name of ['Mt. Rose – Ski Tahoe', 'Ski Bluewood!', '49 Degrees North', '---']) {
      const slug = slugify(name);
      expect(slug === '' || isSlug(slug)).toBe(true);
    }
  });
});

describe('allocateSlugs', () => {
  const area = (sourceId: string, name: string, state = 'CO') => ({ sourceId, name, state });

  it('keeps the stored slug of an area already in the database, even if its name changed', () => {
    const slugs = allocateSlugs([area('aaa111', 'Steamboat Ski Resort')], [{ slug: 'steamboat', sourceId: 'aaa111' }]);
    expect(slugs.get('aaa111')).toBe('steamboat');
  });

  it('tries the name, then name plus state, then name plus the id prefix', () => {
    const slugs = allocateSlugs(
      [area('bbb222aaaa', 'Snow Valley', 'CA'), area('ccc333aaaa', 'Snow Valley', 'CA'), area('ddd444aaaa', 'Snow Valley', 'VT')],
      [{ slug: 'snow-valley', sourceId: null }],
    );
    expect(Object.fromEntries(slugs)).toEqual({
      bbb222aaaa: 'snow-valley-ca',
      ccc333aaaa: 'snow-valley-ccc333',
      ddd444aaaa: 'snow-valley-vt',
    });
  });

  it('gives the same slugs whatever order the areas arrive in', () => {
    const areas = [area('b2', 'Twin Peaks', 'NM'), area('a1', 'Twin Peaks', 'NM'), area('c3', 'Twin Peaks', 'UT')];
    const forward = allocateSlugs(areas, []);
    const backward = allocateSlugs([...areas].reverse(), []);
    expect(Object.fromEntries(backward)).toEqual(Object.fromEntries(forward));
    expect(forward.get('a1')).toBe('twin-peaks');
  });

  it("doesn't move an existing slug when a new area with the same name appears", () => {
    const first = allocateSlugs([area('z9', 'Powder Ridge', 'MN')], []);
    const existing = [...first].map(([sourceId, slug]) => ({ sourceId, slug }));
    const second = allocateSlugs([area('z9', 'Powder Ridge', 'MN'), area('a0', 'Powder Ridge', 'CT')], existing);
    expect(second.get('z9')).toBe('powder-ridge');
    expect(second.get('a0')).toBe('powder-ridge-ct');
  });

  it('falls back to a generic slug for a name with no letters or digits', () => {
    expect(allocateSlugs([area('e5', '???')], []).get('e5')).toBe('ski-area');
  });
});
