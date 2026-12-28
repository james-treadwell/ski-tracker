/**
 * Every snow value the tracked blend computes from one start hour, as sorted JSON lines, so two
 * versions of the code can be compared byte for byte. Read-only: computeBlend writes nothing.
 *
 *   npm run snow:snapshot -- --start 1798484400 --out before.jsonl   (on the old code)
 *   npm run snow:snapshot -- --start 1798484400 --out after.jsonl    (on the new code)
 *   diff before.jsonl after.jsonl
 *
 * loadSeries picks runs relative to the clock as well as the start, so run both between the same two
 * ingests. --start defaults to the current hour.
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { computeBlend, currentHourS, TRACKED } from '../lib/jobs/blend';

const SNOW_FIELDS = [
  'pointId',
  'period',
  'validStart',
  'snowP10Cm',
  'snowP50Cm',
  'snowP90Cm',
  'sweP50Mm',
  'snowLevelM',
  'confidence',
  'confidenceLevel',
] as const;

async function main() {
  const { values: args } = parseArgs({ options: { start: { type: 'string' }, out: { type: 'string' } } });
  const start = args.start === undefined ? currentHourS() : Number(args.start);
  if (!Number.isInteger(start) || start % 3600 !== 0) throw new Error(`--start must be unix seconds on the hour, got ${args.start}`);
  if (!args.out) throw new Error('--out <file> is required');

  const { rows } = await computeBlend(TRACKED, start);
  const lines = rows.map((r) => JSON.stringify(Object.fromEntries(SNOW_FIELDS.map((f) => [f, r[f]])))).sort();
  writeFileSync(args.out, lines.map((l) => `${l}\n`).join(''));
  console.log(`--start ${start} (${new Date(start * 1000).toISOString()}): ${lines.length} rows → ${args.out}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
