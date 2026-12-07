import { describe, expect, it } from 'vitest';
import { CONFIDENCE_THRESHOLDS as T, confidenceLabel, modelDisagreement, relativeSpread } from './aggregate';

describe('relativeSpread: (P90 − P10) / P50', () => {
  it('divides the range by the median', () => {
    expect(relativeSpread(5, 10, 20)).toBe(1.5);
  });

  it('handles a dry median', () => {
    expect(relativeSpread(0, 0, 0)).toBe(0);
    expect(relativeSpread(0, 0.1, 6)).toBe(Infinity);
  });

  it('is null without a range', () => {
    expect(relativeSpread(10, 10, 10, false)).toBeNull();
  });
});

describe('modelDisagreement', () => {
  it('is the coefficient of variation of the models’ totals', () => {
    expect(modelDisagreement([10, 10, 10])).toBe(0);
    expect(modelDisagreement([5, 15])).toBeCloseTo(0.5); // SD 5, mean 10
  });

  it('is 0 when every model is dry and null with fewer than two', () => {
    expect(modelDisagreement([0, 0.2])).toBe(0);
    expect(modelDisagreement([12])).toBeNull();
    expect(modelDisagreement([])).toBeNull();
  });
});

describe('confidenceLabel', () => {
  it('is high only when both are within the high thresholds', () => {
    expect(confidenceLabel(T.spread.high, T.disagreement.high)).toBe('high');
    expect(confidenceLabel(T.spread.high + 0.01, T.disagreement.high)).toBe('medium');
  });

  it('is low when either passes its low threshold', () => {
    expect(confidenceLabel(T.spread.low + 0.01, 0)).toBe('low');
    expect(confidenceLabel(0, T.disagreement.low + 0.01)).toBe('low');
    expect(confidenceLabel(Infinity, null)).toBe('low');
  });

  it('uses whichever measure exists, and is null with neither', () => {
    expect(confidenceLabel(null, 0.1)).toBe('high');
    expect(confidenceLabel(1.5, null)).toBe('medium');
    expect(confidenceLabel(null, null)).toBeNull();
  });
});
