import { describe, expect, it } from 'vitest';
import { summitWind } from './wind';

/** ICAO standard heights: 850 hPa at 1,457 m, 700 hPa at 3,012 m. */
const MIDWAY_M = (1457 + 3012) / 2;
const levels = (wind850Kph: number | null, wind850DirDeg: number | null, wind700Kph: number | null, wind700DirDeg: number | null) => ({
  wind850Kph,
  wind850DirDeg,
  wind700Kph,
  wind700DirDeg,
});
const surface = { windKph: 10, gustKph: 20 };

/** Speed and direction to 1e-9: the u/v round trip leaves float noise. */
function expectWind(wind: ReturnType<typeof summitWind>, kph: number, dirDeg: number) {
  expect(wind).not.toBeNull();
  expect(wind!.kph).toBeCloseTo(kph, 9);
  expect(wind!.dirDeg).toBeCloseTo(dirDeg, 9);
}

describe('summitWind', () => {
  it('interpolates u/v linearly between 850 and 700 hPa by elevation', () => {
    expectWind(summitWind(MIDWAY_M, levels(20, 270, 40, 270), surface), 30, 270);
    // 20 km/h from the north below, 20 from the east above: midway is (−10, −10), 14.1 km/h from 45°.
    expectWind(summitWind(MIDWAY_M, levels(20, 0, 20, 90), surface), Math.hypot(10, 10), 45);
    // A quarter of the way up from 850 hPa.
    expectWind(summitWind(1457 + (3012 - 1457) / 4, levels(20, 270, 60, 270), surface), 30, 270);
  });

  it('clamps to the 700 hPa wind above it and the 850 hPa wind below it', () => {
    expectWind(summitWind(4000, levels(20, 180, 50, 300), surface), 50, 300);
    expectWind(summitWind(3012, levels(20, 180, 50, 300), surface), 50, 300);
    expectWind(summitWind(1000, levels(20, 180, 50, 300), surface), 20, 180);
  });

  it('needs only the level a clamped point uses', () => {
    expectWind(summitWind(3500, levels(null, null, 50, 300), surface), 50, 300);
    expectWind(summitWind(1200, levels(20, 180, null, null), surface), 20, 180);
  });

  it('is null when a level the interpolation needs is missing', () => {
    expect(summitWind(MIDWAY_M, levels(20, 270, null, null), surface)).toBeNull();
    expect(summitWind(MIDWAY_M, levels(20, 270, 40, null), surface)).toBeNull();
    expect(summitWind(3500, levels(20, 270, null, 270), surface)).toBeNull();
    expect(summitWind(3500, levels(null, null, null, null), surface)).toBeNull();
  });

  it("scales the summit speed by the model's 10 m gust factor, never below 1", () => {
    expect(summitWind(3500, levels(null, null, 40, 270), { windKph: 10, gustKph: 25 })!.gustKph).toBeCloseTo(100, 9);
    expect(summitWind(3500, levels(null, null, 40, 270), { windKph: 10, gustKph: 8 })!.gustKph).toBeCloseTo(40, 9);
  });

  it('uses the larger of the 10 m gust and the summit speed when the 10 m wind is under 1 km/h', () => {
    expect(summitWind(3500, levels(null, null, 40, 270), { windKph: 0.5, gustKph: 30 })!.gustKph).toBeCloseTo(40, 9);
    expect(summitWind(3500, levels(null, null, 20, 270), { windKph: 0, gustKph: 30 })!.gustKph).toBe(30);
  });

  it('keeps speed and direction but has no gust without a 10 m gust and speed', () => {
    const noGust = summitWind(3500, levels(null, null, 40, 270), { windKph: 10, gustKph: null });
    expectWind(noGust, 40, 270);
    expect(noGust!.gustKph).toBeNull();
    expect(summitWind(3500, levels(null, null, 40, 270), { windKph: null, gustKph: 30 })!.gustKph).toBeNull();
  });
});
