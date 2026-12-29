import { describe, expect, it } from 'vitest';
import type { NowBand } from '@/lib/observed/now';
import { nowText } from './now-card';

const DENVER = 'America/Denver';
const HOUR = { from: '2026-12-29T15:00:00.000Z', to: '2026-12-29T16:00:00.000Z' };
const LAST_HOUR = { from: '2026-12-29T14:00:00.000Z', to: '2026-12-29T15:00:00.000Z' };

const band = (over: Partial<NowBand> = {}): NowBand => ({
  band: 'base',
  elevM: 3286,
  temp: { known: true, c: -20, source: 'measured', station: 'Jackwhacker Gulch', stationElevM: 3362, asOf: '2026-12-29T15:00:00.000Z' },
  windChillC: -28.6,
  wind: { known: true, kph: 24.14, gustKph: 40.2, dirDeg: 292, ...HOUR },
  sky: { known: true, code: 71, label: 'Light snow', cloudPct: 88, ...HOUR },
  snowLastHour: { known: true, cm: 0.3, ...LAST_HOUR },
  ...over,
});

describe('nowText', () => {
  it('shows a measured band in US units, naming the station, its elevation and the reading time', () => {
    expect(nowText(band(), 'us', DENVER)).toEqual({
      label: 'Base',
      elevation: '10,781 ft',
      temp: {
        known: true,
        value: '-4°F',
        source: 'measured',
        chip: 'Measured',
        detail: 'Jackwhacker Gulch SNOTEL, 11,030 ft, at 8:00 AM MST',
      },
      windChill: '-19°F',
      wind: { known: true, value: 'WNW 15 mph, gusts 25 mph' },
      sky: { known: true, value: 'Light snow, 88% cloud' },
      snowLastHour: { known: true, value: '0.1 in', detail: 'Model estimate for 7–8 AM MST' },
    });
  });

  it('shows a forecast band in metric units with the hour it is for', () => {
    const text = nowText(band({ band: 'summit', elevM: 1100, temp: { known: true, c: -6, source: 'forecast', ...HOUR } }), 'metric', 'America/New_York');
    expect(text).toEqual({
      label: 'Summit',
      elevation: '1,100 m',
      temp: { known: true, value: '-6°C', source: 'forecast', chip: 'Forecast', detail: 'Model blend for 10–11 AM EST' },
      windChill: '-29°C',
      wind: { known: true, value: 'WNW 24 km/h, gusts 40 km/h' },
      sky: { known: true, value: 'Light snow, 88% cloud' },
      snowLastHour: { known: true, value: '0.3 cm', detail: 'Model estimate for 9–10 AM EST' },
    });
  });

  it('hides the wind chill where the formula is not defined, in either unit', () => {
    for (const units of ['us', 'metric'] as const) {
      expect(nowText(band({ windChillC: null }), units, DENVER).windChill).toBeNull();
    }
  });

  it('shows each unknown as a dash with its reason, in either unit', () => {
    const unknown = band({
      temp: { known: false, reason: 'No current station reading within 300 m, and no forecast temperature' },
      windChillC: null,
      wind: { known: false, reason: 'No forecast for this hour yet' },
      sky: { known: false, reason: 'Unrecognized weather code 42' },
      snowLastHour: { known: false, reason: 'No model history for the last hour' },
    });
    for (const units of ['us', 'metric'] as const) {
      expect(nowText(unknown, units, DENVER)).toMatchObject({
        temp: { known: false, value: '—', reason: 'No current station reading within 300 m, and no forecast temperature' },
        windChill: null,
        wind: { known: false, value: '—', reason: 'No forecast for this hour yet' },
        sky: { known: false, value: '—', reason: 'Unrecognized weather code 42' },
        snowLastHour: { known: false, value: '—', reason: 'No model history for the last hour' },
      });
    }
  });

  it('calls wind under half a unit calm, and leaves out what the blend lacks', () => {
    const calm = band({ wind: { known: true, kph: 0.7, gustKph: 8, dirDeg: 10, ...HOUR } });
    expect(nowText(calm, 'us', DENVER).wind).toEqual({ known: true, value: 'Calm, gusts 5 mph' });
    const bare = band({
      wind: { known: true, kph: 10, gustKph: null, dirDeg: null, ...HOUR },
      sky: { known: true, code: 3, label: 'Overcast', cloudPct: null, ...HOUR },
    });
    expect(nowText(bare, 'metric', DENVER)).toMatchObject({ wind: { value: '10 km/h' }, sky: { value: 'Overcast' } });
  });

  it('spans an hour across noon with both halves of the day', () => {
    const noon = band({ temp: { known: true, c: -6, source: 'forecast', from: '2026-12-29T18:00:00.000Z', to: '2026-12-29T19:00:00.000Z' } });
    expect(nowText(noon, 'us', DENVER).temp).toMatchObject({ detail: 'Model blend for 11 AM–12 PM MST' });
  });
});
