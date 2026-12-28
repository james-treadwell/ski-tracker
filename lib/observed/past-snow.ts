/**
 * Observed new snow as the resort page and /api/resorts/[slug]/conditions show it: JSON-safe, one entry
 * per window, either an amount with its source and time, or the reason there is none. An unknown window
 * has no number, so nothing downstream can show it as 0.
 */
import type { NewSnow, Window } from './estimate';

export type PastSnowSource = 'report' | 'snotel' | 'model';

export type PastSnowWindow =
  | {
      known: true;
      /** cm, to a tenth. */
      snowCm: number;
      source: PastSnowSource;
      /** ISO time of the report, or of the newest reading or model hour used. */
      asOf: string;
      /** "3 stations", "22 of 24 h of model history", … */
      detail: string;
    }
  | { known: false; reason: string };

export type PastSnow = Record<Window, PastSnowWindow>;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const iso = (unixS: number) => new Date(unixS * 1000).toISOString();
const known = (cm: number, source: PastSnowSource, asOf: string, detail: string): PastSnowWindow => ({
  known: true,
  snowCm: Math.round(cm * 10) / 10,
  source,
  asOf,
  detail,
});

function toWindow(e: NewSnow): PastSnowWindow {
  switch (e.source) {
    case 'report':
      return known(e.cm, 'report', e.reportedAt.toISOString(), "The resort's own 24 h total");
    case 'snotel':
      return known(e.cm, 'snotel', iso(e.asOf), plural(e.stations, 'station'));
    case 'blend':
      return known(e.cm, 'model', iso(e.asOf), `${e.hours} of ${e.of} h of model history`);
    case 'none':
      switch (e.reason) {
        case 'no-source':
          return { known: false, reason: 'No SNOTEL station near this resort, and no model history yet' };
        case 'snotel-gaps':
          return { known: false, reason: 'Nearby SNOTEL stations are missing readings' };
        case 'model-partial':
          return { known: false, reason: `Model history covers ${e.hours} of ${e.of} hours so far` };
      }
  }
}

export function toPastSnow(e: Record<Window, NewSnow>): PastSnow {
  return { '24h': toWindow(e['24h']), '72h': toWindow(e['72h']), '7d': toWindow(e['7d']) };
}
