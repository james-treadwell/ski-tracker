import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client', () => ({ db: {} }));
const { snowFraction } = await import('./rollup');

describe('snowFraction', () => {
  it('is all snow at or below 0 °C, all rain at or above 2 °C, linear between', () => {
    expect(snowFraction(-10)).toBe(1);
    expect(snowFraction(0)).toBe(1);
    expect(snowFraction(0.5)).toBe(0.75);
    expect(snowFraction(1)).toBe(0.5);
    expect(snowFraction(2)).toBe(0);
    expect(snowFraction(8)).toBe(0);
  });
});
