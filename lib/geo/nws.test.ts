import { describe, expect, it } from 'vitest';
import { coord } from './nws';

describe('coord', () => {
  it('rounds to at most 4 decimals without trailing zeros', () => {
    expect(coord(39.64031234)).toBe('39.6403');
    expect(coord(-106.374261)).toBe('-106.3743');
    expect(coord(-106.5)).toBe('-106.5');
    expect(coord(40)).toBe('40');
  });
});
