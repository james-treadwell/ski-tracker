import { afterEach, describe, expect, it, vi } from 'vitest';
import { durationHours, fetchGridpointSnowfall, fetchLatestDiscussion, parseValidTime, splitIntoHours } from './nws';

function mockFetch(...bodies: { body: unknown; status?: number }[]) {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  for (const { body, status = 200 } of bodies) {
    fn.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
  }
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('durationHours', () => {
  it.each([
    ['PT1H', 1],
    ['PT6H', 6],
    ['P1D', 24],
    ['P1DT6H', 30],
    ['PT120M', 2],
  ])('%s → %i h', (d, h) => expect(durationHours(d)).toBe(h));

  it.each(['P', 'PT', 'PT30M', '6H', 'P1W'])('rejects %s', (d) => expect(() => durationHours(d)).toThrow());
});

describe('parseValidTime', () => {
  it('parses start and duration', () => {
    const { start, hours } = parseValidTime('2026-12-14T06:00:00+00:00/PT6H');
    expect(start.toISOString()).toBe('2026-12-14T06:00:00.000Z');
    expect(hours).toBe(6);
  });

  it('rejects malformed values', () => {
    expect(() => parseValidTime('2026-12-14T06:00:00+00:00')).toThrow();
    expect(() => parseValidTime('2026-12-14T06:30:00+00:00/PT1H')).toThrow(/on the hour/);
    expect(() => parseValidTime('nope/PT1H')).toThrow();
  });
});

describe('splitIntoHours', () => {
  it('spreads each interval evenly and conserves the total', () => {
    const hours = splitIntoHours([
      { validTime: '2026-12-14T04:00:00+00:00/PT2H', value: 5.08 },
      { validTime: '2026-12-14T06:00:00+00:00/PT6H', value: 25.4 },
      { validTime: '2026-12-14T12:00:00+00:00/PT6H', value: null },
    ]);
    expect(hours).toHaveLength(8);
    expect(hours[0]).toEqual({ validTime: new Date('2026-12-14T04:00:00Z'), snowfallMm: 2.54 });
    expect(hours[2].validTime.toISOString()).toBe('2026-12-14T06:00:00.000Z');
    expect(hours[2].snowfallMm).toBeCloseTo(4.2333, 4);
    expect(hours.at(-1)!.validTime.toISOString()).toBe('2026-12-14T11:00:00.000Z');
    expect(hours.reduce((a, h) => a + h.snowfallMm, 0)).toBeCloseTo(30.48, 10);
  });

  it('sorts output and rejects overlapping intervals', () => {
    const out = splitIntoHours([
      { validTime: '2026-12-14T06:00:00+00:00/PT1H', value: 1 },
      { validTime: '2026-12-14T05:00:00+00:00/PT1H', value: 2 },
    ]);
    expect(out.map((h) => h.snowfallMm)).toEqual([2, 1]);
    expect(() =>
      splitIntoHours([
        { validTime: '2026-12-14T06:00:00+00:00/PT6H', value: 1 },
        { validTime: '2026-12-14T08:00:00+00:00/PT1H', value: 1 },
      ]),
    ).toThrow(/Overlapping/);
  });
});

describe('fetchGridpointSnowfall', () => {
  const grid = (uom = 'wmoUnit:mm') => ({
    properties: {
      updateTime: '2026-12-03T22:46:39+00:00',
      snowfallAmount: { uom, values: [{ validTime: '2026-12-03T18:00:00+00:00/PT6H', value: 12 }] },
    },
  });

  it('requests the gridpoint with a User-Agent and returns hourly snowfall', async () => {
    const fetch = mockFetch({ body: grid() });
    const res = await fetchGridpointSnowfall('GJT', 174, 121);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.weather.gov/gridpoints/GJT/174,121');
    expect(new Headers(init?.headers).get('User-Agent')).toBeTruthy();
    expect(res.updateTime.toISOString()).toBe('2026-12-03T22:46:39.000Z');
    expect(res.hours).toHaveLength(6);
    expect(res.hours[0].snowfallMm).toBe(2);
  });

  it('rejects a unit other than mm', async () => {
    mockFetch({ body: grid('wmoUnit:cm') });
    await expect(fetchGridpointSnowfall('GJT', 174, 121)).rejects.toThrow();
  });

  it('reports the NWS problem detail on a 404 without retrying', async () => {
    const fetch = mockFetch({ body: { title: 'Not Found', detail: 'Not Found', status: 404 }, status: 404 });
    await expect(fetchGridpointSnowfall('XXX', 1, 1)).rejects.toThrow('NWS 404');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('fetchLatestDiscussion', () => {
  const item = (id: string, issuanceTime: string) => ({
    '@id': `https://api.weather.gov/products/${id}`,
    id,
    issuanceTime,
  });

  it('fetches the newest product in the list', async () => {
    const fetch = mockFetch(
      {
        body: {
          '@graph': [item('older', '2026-12-03T17:43:00+00:00'), item('newest', '2026-12-03T20:11:00+00:00')],
        },
      },
      {
        body: {
          id: 'newest',
          productCode: 'AFD',
          issuanceTime: '2026-12-03T20:11:00+00:00',
          productText: '\n000\nFXUS65 KGJT 032011\nAFDGJT\n...',
        },
      },
    );
    const d = await fetchLatestDiscussion('GJT');
    expect(fetch.mock.calls[0][0]).toBe('https://api.weather.gov/products/types/AFD/locations/GJT');
    expect(fetch.mock.calls[1][0]).toBe('https://api.weather.gov/products/newest');
    expect(d).toEqual({
      productId: 'newest',
      office: 'GJT',
      issuedAt: new Date('2026-12-03T20:11:00Z'),
      text: '\n000\nFXUS65 KGJT 032011\nAFDGJT\n...',
    });
  });

  it('returns null when the office has no AFDs', async () => {
    mockFetch({ body: { '@graph': [] } });
    expect(await fetchLatestDiscussion('GJT')).toBeNull();
  });
});
