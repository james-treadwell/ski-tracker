import { describe, expect, it } from 'vitest';
import { formatFeet, formatFeetRange, formatInches, formatSnowRange } from './format';

const inCm = (inches: number) => inches * 2.54;

describe('formatSnowRange', () => {
  it('shows P50 with the P10–P90 range in whole inches', () => {
    expect(formatSnowRange({ p10Cm: inCm(5), p50Cm: inCm(8), p90Cm: inCm(12) })).toBe('likely 8 in (5–12)');
  });

  it('drops the range when it rounds to P50 (no ensemble)', () => {
    expect(formatSnowRange({ p10Cm: inCm(8.2), p50Cm: inCm(8), p90Cm: inCm(7.9) })).toBe('likely 8 in');
  });

  it('reads a trace as "< 1 in", keeping a range that reaches an inch or more', () => {
    expect(formatSnowRange({ p10Cm: 0, p50Cm: 0.5, p90Cm: inCm(3) })).toBe('likely < 1 in (0–3)');
    expect(formatSnowRange({ p10Cm: 0, p50Cm: 0, p90Cm: inCm(2) })).toBe('likely < 1 in (0–2)');
  });

  it('says none expected when everything is dry', () => {
    expect(formatSnowRange({ p10Cm: 0, p50Cm: 0, p90Cm: 0 })).toBe('none expected');
    expect(formatSnowRange({ p10Cm: 0, p50Cm: 0, p90Cm: 0.5 })).toBe('none expected');
  });
});

describe('formatInches / formatFeet', () => {
  it('rounds to whole units', () => {
    expect(formatInches(inCm(6))).toBe('6 in');
    expect(formatInches(0.3)).toBe('< 1 in');
    expect(formatInches(0)).toBe('0 in');
    expect(formatFeet(3978)).toBe('13,051 ft');
    expect(formatFeetRange(3286, 3978)).toBe('10,781–13,051 ft');
  });
});
