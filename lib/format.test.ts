import { describe, expect, it } from 'vitest';
import { afdExcerpt, confidenceLevel, formatFeet, formatFeetRange, formatInches, formatRangeIn, formatSnowRange, parseAfd } from './format';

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

describe('confidenceLevel / formatRangeIn', () => {
  it('labels confidence and hides a range that rounds away', () => {
    expect(confidenceLevel(null)).toBeNull();
    expect(confidenceLevel(0.6)).toBe('High');
    expect(confidenceLevel(0.3)).toBe('Medium');
    expect(confidenceLevel(0.29)).toBe('Low');
    expect(formatRangeIn(inCm(5), inCm(12))).toBe('5–12 in');
    expect(formatRangeIn(inCm(5.1), inCm(4.9))).toBeNull();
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
