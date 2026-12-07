import { describe, expect, it } from 'vitest';
import { cmToIn, cToF, kmToMi, mmToIn, mToFt, parseUnits, toDisplay } from './units';

describe('units', () => {
  it('converts metric to US', () => {
    expect(cmToIn(2.54)).toBeCloseTo(1);
    expect(mmToIn(25.4)).toBeCloseTo(1);
    expect(mToFt(1000)).toBeCloseTo(3280.84);
    expect(cToF(-10)).toBe(14);
    expect(cToF(0)).toBe(32);
    expect(kmToMi(1.609344)).toBeCloseTo(1);
  });

  it('leaves metric values alone in metric', () => {
    expect(toDisplay.snow(20, 'metric')).toBe(20);
    expect(toDisplay.temp(-3, 'metric')).toBe(-3);
    expect(toDisplay.snow(2.54, 'us')).toBeCloseTo(1);
  });

  it('parses the cookie, defaulting to US units', () => {
    expect(parseUnits('metric')).toBe('metric');
    expect(parseUnits('us')).toBe('us');
    expect(parseUnits(undefined)).toBe('us');
    expect(parseUnits('imperial')).toBe('us');
  });
});
