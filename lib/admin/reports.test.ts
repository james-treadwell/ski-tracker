import { describe, expect, it } from 'vitest';
import { parseReport, type ReportFields, utcToZonedLocal, zonedLocalToUtc } from './reports';

const TZ = 'America/Denver';
const NOW = new Date('2026-12-09T20:00:00Z'); // 1 PM MST

const fields = (over: Partial<ReportFields> = {}): ReportFields => ({
  reportedAt: '2026-12-09T07:00',
  new24h: '6',
  new48h: '10',
  baseDepth: '',
  source: '',
  units: 'us',
  ...over,
});

describe('zonedLocalToUtc', () => {
  it('reads wall-clock time in the resort’s zone, across DST', () => {
    expect(zonedLocalToUtc('2026-12-09T07:00', TZ)?.toISOString()).toBe('2026-12-09T14:00:00.000Z'); // MST, −7
    expect(zonedLocalToUtc('2026-07-01T07:00', TZ)?.toISOString()).toBe('2026-07-01T13:00:00.000Z'); // MDT, −6
  });

  it('round-trips with utcToZonedLocal', () => {
    expect(utcToZonedLocal(NOW, TZ)).toBe('2026-12-09T13:00');
    expect(zonedLocalToUtc(utcToZonedLocal(NOW, TZ), TZ)?.getTime()).toBe(NOW.getTime());
  });

  it('is null for malformed input', () => {
    expect(zonedLocalToUtc('', TZ)).toBeNull();
    expect(zonedLocalToUtc('2026-12-09 07:00', TZ)).toBeNull();
  });
});

describe('parseReport', () => {
  it('converts inches to cm and defaults the source', () => {
    const r = parseReport(fields(), TZ, NOW);
    expect(r).toEqual({
      ok: true,
      report: { reportedAt: new Date('2026-12-09T14:00:00Z'), new24hCm: 15.2, new48hCm: 25.4, baseDepthCm: null, source: 'manual' },
    });
  });

  it('keeps metric values as typed', () => {
    const r = parseReport(fields({ units: 'metric', new24h: '15', new48h: '', baseDepth: '120', source: ' Vail snow report ' }), TZ, NOW);
    expect(r.ok && r.report).toMatchObject({ new24hCm: 15, new48hCm: null, baseDepthCm: 120, source: 'Vail snow report' });
  });

  it('accepts 0 as a real report of no new snow', () => {
    expect(parseReport(fields({ new24h: '0', new48h: '0' }), TZ, NOW).ok).toBe(true);
  });

  it('needs at least one amount', () => {
    expect(parseReport(fields({ new24h: '', new48h: '' }), TZ, NOW)).toEqual({ ok: false, errors: { form: 'Enter at least one amount.' } });
  });

  it('reports every bad field at once', () => {
    const r = parseReport(fields({ new24h: '-1', baseDepth: 'abc', reportedAt: '' }), TZ, NOW);
    expect(r.ok).toBe(false);
    expect(!r.ok && Object.keys(r.errors).sort()).toEqual(['baseDepth', 'new24h']);
  });

  it('checks the time and the totals', () => {
    const errs = (over: Partial<ReportFields>) => {
      const r = parseReport(fields(over), TZ, NOW);
      return r.ok ? {} : r.errors;
    };
    expect(errs({ reportedAt: '' }).reportedAt).toMatch(/date and time/);
    expect(errs({ reportedAt: '2026-12-09T16:00' }).reportedAt).toMatch(/future/);
    expect(errs({ reportedAt: '2025-11-01T07:00' }).reportedAt).toMatch(/year/);
    expect(errs({ new24h: '8', new48h: '6' }).new48h).toMatch(/less than/);
    expect(errs({ new24h: '70' }).new24h).toMatch(/more than 60 in/);
    expect(errs({ units: 'metric', new24h: '200' }).new24h).toMatch(/more than 152 cm/);
  });
});
