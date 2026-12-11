/** data/resorts.json: the hand-picked resorts the jobs forecast, read by the seed and the ski-area importer. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const TrackedResort = z.object({
  id: z.string().min(1), // the resort's slug
  name: z.string().min(1),
  state: z.string().length(2),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  base_elevation_m: z.number(),
  mid_elevation_m: z.number(),
  summit_elevation_m: z.number(),
  /** The resort's ski area in OpenSkiMap (properties.id). */
  openskimap_id: z.string().regex(/^[0-9a-f]{40}$/),
});
export type TrackedResort = z.infer<typeof TrackedResort>;

export async function loadTrackedResorts(): Promise<TrackedResort[]> {
  const file = path.join(process.cwd(), 'data', 'resorts.json');
  return z.array(TrackedResort).parse(JSON.parse(await readFile(file, 'utf8')));
}
