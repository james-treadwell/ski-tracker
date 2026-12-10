import { describe, expect, it } from 'vitest';
import { niceAxis, plotLevel } from './hourly-snow-chart';

describe('niceAxis', () => {
  it('picks round steps that cover the data in at most five intervals', () => {
    expect(niceAxis(0, 0.24, [0.05, 0.1, 0.2])).toEqual({ domain: [0, 0.25], ticks: [0, 0.05, 0.1, 0.15, 0.2, 0.25] });
    expect(niceAxis(800, 10_346, [1000, 2000, 2500, 5000])).toEqual({
      domain: [0, 12_500],
      ticks: [0, 2500, 5000, 7500, 10_000, 12_500],
    });
  });

  it('never returns an empty domain for flat data', () => {
    expect(niceAxis(0, 0, [0.1])).toEqual({ domain: [0, 0.1], ticks: [0, 0.1] });
  });
});

describe('plotLevel', () => {
  it('converts the snow level to display units', () => {
    expect(plotLevel(3000, 'us')).toBe(9843);
    expect(plotLevel(3000, 'metric')).toBe(3000);
    expect(plotLevel(null, 'us')).toBeNull();
  });

  it('holds a below-sea-level snow level at the axis floor instead of drawing under it', () => {
    expect(plotLevel(-502, 'us')).toBe(0);
    expect(plotLevel(-1, 'metric')).toBe(0);
  });
});
