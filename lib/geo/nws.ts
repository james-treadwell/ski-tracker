/** NWS /points lookup: the forecast office and grid cell covering a coordinate. */
import { z } from 'zod';
import { getJson, throttle } from './http';

/** api.weather.gov asks clients to stay well under its limit; every /points call shares this budget. */
const nwsSlot = throttle(5);

/** NWS rejects/redirects coordinates with more than 4 decimals. */
export const coord = (n: number) => String(Number(n.toFixed(4)));

const NwsPoint = z.object({
  properties: z.object({
    gridId: z.string(),
    gridX: z.number().int(),
    gridY: z.number().int(),
    timeZone: z.string(),
  }),
});

export async function fetchNwsPoint(lat: number, lon: number) {
  const url = `https://api.weather.gov/points/${coord(lat)},${coord(lon)}`;
  const json = await getJson(url, { Accept: 'application/geo+json' }, 4, nwsSlot);
  const p = NwsPoint.parse(json).properties;
  return { office: p.gridId, gridX: p.gridX, gridY: p.gridY, timeZone: p.timeZone };
}
