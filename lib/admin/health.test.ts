import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client', () => ({ db: {} }));
const { EXPECTED_SOURCES, healthOf, sourceStatuses } = await import('./health');

const NOW = new Date('2026-12-09T20:00:00Z');
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

describe('healthOf', () => {
  it('is ok within one missed run plus grace, stale after', () => {
    expect(healthOf(1, ago(2.4), 'ok', NOW)).toBe('ok');
    expect(healthOf(1, ago(2.6), 'ok', NOW)).toBe('stale');
    expect(healthOf(24, ago(48.4), 'ok', NOW)).toBe('ok');
    expect(healthOf(24, ago(49), 'ok', NOW)).toBe('stale');
  });

  it('flags a failed latest run while the last success is still fresh', () => {
    expect(healthOf(1, ago(1), 'error', NOW)).toBe('failing');
    expect(healthOf(1, ago(1), 'running', NOW)).toBe('ok');
    expect(healthOf(1, ago(5), 'error', NOW)).toBe('stale');
  });

  it('is never without a success', () => {
    expect(healthOf(6, null, 'error', NOW)).toBe('never');
  });
});

describe('sourceStatuses', () => {
  it('lists every expected source, then recently active unexpected ones as other', () => {
    const rows = sourceStatuses(
      [
        { source: 'blend', model: null, lastOk: ago(0.5), lastRun: ago(0.5), lastStatus: 'ok' },
        { source: 'mystery', model: 'x', lastOk: ago(1), lastRun: ago(1), lastStatus: 'ok' },
        { source: 'open-meteo-ensemble', model: 'icon_eps', lastOk: ago(120), lastRun: ago(120), lastStatus: 'ok' },
      ],
      NOW,
    );
    expect(rows).toHaveLength(EXPECTED_SOURCES.length + 1);
    expect(rows.find((r) => r.source === 'blend')).toMatchObject({ job: 'short-range', health: 'ok' });
    expect(rows.find((r) => r.source === 'snotel')).toMatchObject({ health: 'never', lastOk: null });
    expect(rows.at(-1)).toMatchObject({ job: 'other', source: 'mystery', health: 'ok' });
  });
});
