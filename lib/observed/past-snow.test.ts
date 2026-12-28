import { describe, expect, it } from 'vitest';
import type { NewSnow } from './estimate';
import { toPastSnow } from './past-snow';

const at = (iso: string) => Date.parse(iso) / 1000;
const none: NewSnow = { source: 'none', cm: null, reason: 'no-source' };

describe('toPastSnow', () => {
  it('rounds to a tenth and dates each known window in ISO', () => {
    const p = toPastSnow({
      '24h': { source: 'report', cm: 12.345, reportedAt: new Date('2026-12-28T13:30:00Z') },
      '72h': { source: 'snotel', cm: 30.4999, stations: 3, asOf: at('2026-12-28T17:00:00Z') },
      '7d': { source: 'blend', cm: 41.06, hours: 160, of: 168, asOf: at('2026-12-28T18:00:00Z') },
    });

    expect(p).toEqual({
      '24h': { known: true, snowCm: 12.3, source: 'report', asOf: '2026-12-28T13:30:00.000Z', detail: "The resort's own 24 h total" },
      '72h': { known: true, snowCm: 30.5, source: 'snotel', asOf: '2026-12-28T17:00:00.000Z', detail: '3 stations' },
      '7d': { known: true, snowCm: 41.1, source: 'model', asOf: '2026-12-28T18:00:00.000Z', detail: '160 of 168 h of model history' },
    });
  });

  it('keeps a measured 0 as a known 0', () => {
    const p = toPastSnow({ '24h': { source: 'snotel', cm: 0.04, stations: 1, asOf: at('2026-12-28T17:00:00Z') }, '72h': none, '7d': none });
    expect(p['24h']).toMatchObject({ known: true, snowCm: 0, detail: '1 station' });
  });

  it('gives an unknown window a reason and no number', () => {
    const p = toPastSnow({
      '24h': { source: 'none', cm: null, reason: 'model-partial', hours: 20, of: 24 },
      '72h': { source: 'none', cm: null, reason: 'snotel-gaps' },
      '7d': none,
    });

    expect(p).toEqual({
      '24h': { known: false, reason: 'Model history covers 20 of 24 hours so far' },
      '72h': { known: false, reason: 'Nearby SNOTEL stations are missing readings' },
      '7d': { known: false, reason: 'No SNOTEL station near this resort, and no model history yet' },
    });
  });
});
