import { describe, expect, it } from 'vitest';
import { pastSnowText } from './past-snow';

const DENVER = 'America/Denver';
const asOf = '2026-12-28T17:00:00.000Z';

describe('pastSnowText', () => {
  it('shows the amount in inches with its source and the time in the resort time zone', () => {
    expect(pastSnowText({ known: true, snowCm: 20.3, source: 'snotel', asOf, detail: '3 stations' }, 'us', DENVER)).toEqual({
      known: true,
      amount: '8 in',
      source: 'snotel',
      chip: 'SNOTEL',
      asOf: 'as of Mon, 10:00 AM MST',
      detail: '3 stations',
    });
  });

  it('shows a known 0 as 0', () => {
    expect(pastSnowText({ known: true, snowCm: 0, source: 'model', asOf, detail: '24 of 24 h of model history' }, 'us', DENVER))
      .toMatchObject({ amount: '0 in', chip: 'Model estimate' });
  });

  it('shows centimetres in metric', () => {
    expect(pastSnowText({ known: true, snowCm: 20.3, source: 'report', asOf, detail: '' }, 'metric', 'America/New_York'))
      .toMatchObject({ amount: '20 cm', chip: 'Resort report', asOf: 'as of Mon, 12:00 PM EST' });
  });

  it('shows an unknown window as a dash with its reason, in either unit', () => {
    const w = { known: false, reason: 'Nearby SNOTEL stations are missing readings' } as const;
    for (const units of ['us', 'metric'] as const) {
      expect(pastSnowText(w, units, DENVER)).toEqual({ known: false, amount: '—', reason: 'Nearby SNOTEL stations are missing readings' });
    }
  });
});
