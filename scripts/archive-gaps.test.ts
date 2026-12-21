import { describe, expect, it } from 'vitest';
import { expectedHours, hourRanges, missingHours } from './archive-gaps';

const H = 3600;
const END = Date.UTC(2026, 11, 21, 12) / 1000;

describe('expectedHours', () => {
  it('lists the hourly stamps ending at the given hour, oldest first', () => {
    expect(expectedHours(END, 3)).toEqual([END - 2 * H, END - H, END]);
    expect(expectedHours(END, 48)).toHaveLength(48);
  });
});

describe('missingHours', () => {
  const expected = expectedHours(END, 6);

  it('is empty when every hour has a row, ignoring rows outside the window', () => {
    expect(missingHours(expected, [...expected, END + H, END - 10 * H])).toEqual([]);
  });

  it('lists the hours without a row', () => {
    expect(missingHours(expected, [END - 5 * H, END - 2 * H, END])).toEqual([END - 4 * H, END - 3 * H, END - H]);
  });

  it('lists every hour when there are no rows', () => {
    expect(missingHours(expected, [])).toEqual(expected);
  });
});

describe('hourRanges', () => {
  it('groups consecutive hours into runs', () => {
    expect(hourRanges([END - 4 * H, END - 3 * H, END - H])).toEqual([
      [END - 4 * H, END - 3 * H],
      [END - H, END - H],
    ]);
    expect(hourRanges([])).toEqual([]);
  });
});
