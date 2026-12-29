import { describe, expect, it } from 'vitest';
import { cToF, KM_PER_MI } from '../units';
import { windChillC, windChillF } from './wind-chill';

/**
 * Cells of the NWS Wind Chill Chart (https://www.weather.gov/safety/cold-wind-chill-chart; the page text
 * states the first, the chart image the rest):
 * [air temperature °F, wind mph, wind chill °F as printed].
 */
const CHART: [number, number, number][] = [
  [0, 15, -19],
  [30, 10, 21],
  [-10, 20, -35],
  [20, 30, 1],
  [40, 5, 36],
  [-20, 40, -57],
  [-45, 60, -98],
];

describe('windChillF', () => {
  it.each(CHART)('%i °F at %i mph reads %i °F, as on the NWS chart', (tF, mph, chart) => {
    expect(Math.round(windChillF(tF, mph)!)).toBe(chart);
  });

  it('is defined at 50 °F and not above it', () => {
    expect(windChillF(50, 10)).not.toBeNull();
    expect(windChillF(50.1, 10)).toBeNull();
  });

  it('is defined at 3 mph and not below it', () => {
    expect(windChillF(0, 3)).not.toBeNull();
    expect(windChillF(0, 2.9)).toBeNull();
  });
});

describe('windChillC', () => {
  it('converts in and out of °F: 0 °F at 15 mph is −19 °F', () => {
    const c = windChillC((0 - 32) * (5 / 9), 15 * KM_PER_MI)!;
    expect(Math.round(cToF(c))).toBe(-19);
  });

  it('is null above 10 °C (50 °F) or below about 4.8 km/h (3 mph)', () => {
    expect(windChillC(10.1, 20)).toBeNull();
    expect(windChillC(-5, 4.7)).toBeNull();
    expect(windChillC(-5, 4.9)).not.toBeNull();
  });
});
