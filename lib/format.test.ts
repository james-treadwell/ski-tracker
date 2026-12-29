import { describe, expect, it } from 'vitest';
import {
  afdExcerpt,
  confidenceLevel,
  formatDistance,
  formatElevation,
  formatElevationRange,
  formatPrecip,
  formatSnow,
  formatSnowChange,
  formatSnowLevel,
  formatSnowRange,
  formatSnowSpan,
  formatSnowTenths,
  formatTemp,
  formatTempRange,
  formatWind,
  parseAfd,
} from './format';

const inCm = (inches: number) => inches * 2.54;

describe('formatSnowRange', () => {
  it('shows P50 with the P10–P90 range in whole inches', () => {
    expect(formatSnowRange({ p10Cm: inCm(5), p50Cm: inCm(8), p90Cm: inCm(12) }, 'us')).toBe('likely 8 in (5–12)');
  });

  it('shows whole centimetres in metric', () => {
    expect(formatSnowRange({ p10Cm: 12.7, p50Cm: 20.3, p90Cm: 30.5 }, 'metric')).toBe('likely 20 cm (13–31)');
  });

  it('drops the range when it rounds to P50 (no ensemble)', () => {
    expect(formatSnowRange({ p10Cm: inCm(8.2), p50Cm: inCm(8), p90Cm: inCm(7.9) }, 'us')).toBe('likely 8 in');
  });

  it('reads a trace as "< 1 in", keeping a range that reaches an inch or more', () => {
    expect(formatSnowRange({ p10Cm: 0, p50Cm: 0.5, p90Cm: inCm(3) }, 'us')).toBe('likely < 1 in (0–3)');
    expect(formatSnowRange({ p10Cm: 0, p50Cm: 0, p90Cm: inCm(2) }, 'us')).toBe('likely < 1 in (0–2)');
    // The same trace is a whole centimetre in metric.
    expect(formatSnowRange({ p10Cm: 0, p50Cm: 0.5, p90Cm: 1.2 }, 'metric')).toBe('likely 1 cm (0–1)');
  });

  it('says none expected when everything is dry', () => {
    expect(formatSnowRange({ p10Cm: 0, p50Cm: 0, p90Cm: 0 }, 'us')).toBe('none expected');
    expect(formatSnowRange({ p10Cm: 0, p50Cm: 0, p90Cm: 0.5 }, 'us')).toBe('none expected');
  });
});

describe('unit formatters', () => {
  it('formats snow, spans and changes in either unit', () => {
    expect(formatSnow(inCm(6), 'us')).toBe('6 in');
    expect(formatSnow(15.24, 'metric')).toBe('15 cm');
    expect(formatSnow(0.3, 'us')).toBe('< 1 in');
    expect(formatSnow(0, 'metric')).toBe('0 cm');
    expect(formatSnowSpan(inCm(5), inCm(12), 'us')).toBe('5–12 in');
    expect(formatSnowSpan(inCm(5.1), inCm(4.9), 'us')).toBeNull();
    expect(formatSnowChange(inCm(2), 'us')).toBe('+2 in');
    expect(formatSnowChange(-2.6, 'metric')).toBe('−3 cm');
    expect(formatSnowChange(0.2, 'us')).toBe('0 in');
    expect(formatSnowTenths(0.5, 'us')).toBe('0.2 in');
    expect(formatSnowTenths(0.1, 'us')).toBe('< 0.1 in');
    expect(formatSnowTenths(0.5, 'metric')).toBe('0.5 cm');
  });

  it('formats elevation, temperature, precipitation and distance', () => {
    expect(formatElevation(3978, 'us')).toBe('13,051 ft');
    expect(formatElevation(3978, 'metric')).toBe('3,978 m');
    expect(formatElevationRange(3286, 3978, 'us')).toBe('10,781–13,051 ft');
    expect(formatElevationRange(3286, 3978, 'metric')).toBe('3,286–3,978 m');
    expect(formatTempRange(-10.4, -5.2, 'us')).toBe('13° / 23°F');
    expect(formatTempRange(-10.4, -5.2, 'metric')).toBe('-10° / -5°C');
    expect(formatPrecip(5.08, 'us')).toBe('0.20 in');
    expect(formatPrecip(5.08, 'metric')).toBe('5 mm');
    expect(formatDistance(2.6, 'us')).toBe('1.6 mi');
    expect(formatDistance(2.6, 'metric')).toBe('2.6 km');
  });

  it('formats a temperature and a wind speed in whole units', () => {
    expect(formatTemp(-28.6, 'us')).toBe('-19°F');
    expect(formatTemp(-28.6, 'metric')).toBe('-29°C');
    expect(formatTemp(-0.2, 'metric')).toBe('0°C');
    expect(formatWind(24.14, 'us')).toBe('15 mph');
    expect(formatWind(24.14, 'metric')).toBe('24 km/h');
  });
});

describe('confidenceLevel', () => {
  it('labels confidence', () => {
    expect(confidenceLevel(null)).toBeNull();
    expect(confidenceLevel('high')).toBe('High');
    expect(confidenceLevel('medium')).toBe('Medium');
    expect(confidenceLevel('low')).toBe('Low');
  });
});

const AFD = `
000
FXUS65 KBOU 071109
AFDBOU

Area Forecast Discussion
National Weather Service Denver/Boulder CO
409 AM MST Mon Dec 7 2026

.KEY MESSAGES...

- Dry and chilly weather to start the week, then moderating
  temperatures for the end of the workweek.

- Breezy on Wednesday.

&&

.DISCUSSION /Through Sunday/...
Issued at 1201 AM MST Mon Dec 7 2026

An area of high pressure has began
to drift over northern Colorado.

&&
`;

describe('parseAfd / afdExcerpt', () => {
  it('drops the header and Issued-at lines, names headings and rejoins wrapped lines', () => {
    const { office, blocks } = parseAfd(AFD);
    expect(office).toBe('Denver/Boulder CO');
    expect(blocks).toEqual([
      { kind: 'heading', text: 'Key messages' },
      { kind: 'text', text: '- Dry and chilly weather to start the week, then moderating temperatures for the end of the workweek.' },
      { kind: 'text', text: '- Breezy on Wednesday.' },
      { kind: 'heading', text: 'Discussion (through Sunday)' },
      { kind: 'text', text: 'An area of high pressure has began to drift over northern Colorado.' },
    ]);
  });

  it('sentence-cases all-caps qualifiers but keeps day names capitalized', () => {
    expect(parseAfd('.LONG TERM /TUESDAY THROUGH SUNDAY/...\nText.').blocks[0]).toEqual({ kind: 'heading', text: 'Long term (Tuesday through Sunday)' });
  });

  it('keeps text after a heading on the same line', () => {
    expect(parseAfd('.UPDATE...Snow ending by noon.\n').blocks).toEqual([
      { kind: 'heading', text: 'Update' },
      { kind: 'text', text: 'Snow ending by noon.' },
    ]);
  });

  it('cuts at a word boundary with an ellipsis and never ends on a bare heading', () => {
    const { blocks } = parseAfd(AFD);
    const short = afdExcerpt(blocks, 60);
    expect(short.truncated).toBe(true);
    expect(short.blocks.at(-1)!.text).toMatch(/[a-z]…$/);
    expect(short.blocks.at(-1)!.text).not.toMatch(/ …$/);
    const noDangling = afdExcerpt(blocks, 125);
    expect(noDangling.blocks.at(-1)!.kind).toBe('text');
    expect(afdExcerpt(blocks, 10_000)).toEqual({ blocks, truncated: false });
  });

  it('returns nothing for text without sections', () => {
    expect(parseAfd('no sections here').blocks).toEqual([]);
  });
});

describe('formatSnowLevel', () => {
  it('formats a snow level like an elevation', () => {
    expect(formatSnowLevel(1345, 'us')).toBe('4,413 ft');
    expect(formatSnowLevel(0, 'metric')).toBe('0 m');
  });

  it('never shows a negative elevation: very cold air puts the snow level below sea level', () => {
    expect(formatSnowLevel(-502, 'us')).toBe('below sea level');
    expect(formatSnowLevel(-50, 'metric')).toBe('below sea level');
  });
});
