/**
 * Display formatting. Data is metric; every formatter takes the reader's units (lib/units.ts).
 */
import { toDisplay, UNIT_LABEL, type Units } from './units';

export interface SnowRange {
  p10Cm: number;
  p50Cm: number;
  p90Cm: number;
}

const snowWhole = (cm: number, units: Units) => Math.round(toDisplay.snow(cm, units));

/** Whole inches or cm, e.g. "8 in"; "< 1 in" for a trace, "0 in" when dry. */
export function formatSnow(cm: number, units: Units): string {
  const value = snowWhole(cm, units);
  const unit = UNIT_LABEL.snow[units];
  if (value >= 1) return `${value} ${unit}`;
  return cm > 0 ? `< 1 ${unit}` : `0 ${unit}`;
}

/**
 * "likely 8 in (5–12)": P50 in whole units, with the P10–P90 range when it differs from P50 once
 * rounded. Under half a unit reads "likely < 1 in", and a dry forecast "none expected".
 */
export function formatSnowRange({ p10Cm, p50Cm, p90Cm }: SnowRange, units: Units): string {
  const [p10, p50, p90] = [p10Cm, p50Cm, p90Cm].map((cm) => snowWhole(cm, units));
  const unit = UNIT_LABEL.snow[units];
  const range = p10 !== p50 || p90 !== p50 ? ` (${p10}–${p90})` : '';
  if (p50 >= 1) return `likely ${p50} ${unit}${range}`;
  if (p50Cm > 0 || p90 >= 1) return `likely < 1 ${unit}${range}`;
  return 'none expected';
}

/** "5–12 in" from P10/P90 (cm), or null when they round to the same value. */
export function formatSnowSpan(p10Cm: number, p90Cm: number, units: Units): string | null {
  const [lo, hi] = [p10Cm, p90Cm].map((cm) => snowWhole(cm, units));
  return lo === hi ? null : `${lo}–${hi} ${UNIT_LABEL.snow[units]}`;
}

/** A signed whole change in snow depth, e.g. "+2 in", "−1 in", "0 in". */
export function formatSnowChange(deltaCm: number, units: Units): string {
  const value = snowWhole(deltaCm, units);
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value)} ${UNIT_LABEL.snow[units]}`;
}

/** Hourly snowfall to a tenth, e.g. "0.2 in"; "< 0.1 in" for a trace. */
export function formatSnowTenths(cm: number, units: Units): string {
  const value = toDisplay.snow(cm, units);
  const unit = UNIT_LABEL.snow[units];
  if (value === 0) return `0 ${unit}`;
  return value < 0.05 ? `< 0.1 ${unit}` : `${value.toFixed(1)} ${unit}`;
}

/** Liquid precipitation: inches to hundredths ("0.20 in") or whole millimetres ("5 mm"). */
export function formatPrecip(mm: number, units: Units): string {
  const value = toDisplay.precip(mm, units);
  return units === 'us' ? `${value.toFixed(2)} in` : `${Math.round(value)} mm`;
}

const elevationNumber = (m: number, units: Units) => Math.round(toDisplay.elevation(m, units)).toLocaleString('en-US');

/** Elevation with a thousands separator, e.g. "13,050 ft" or "3,978 m". */
export function formatElevation(m: number, units: Units): string {
  return `${elevationNumber(m, units)} ${UNIT_LABEL.elevation[units]}`;
}

/**
 * A snow level, e.g. "4,413 ft". In very cold air the freezing level extrapolates below the ground and
 * even below sea level: that means snow at every elevation, not a negative height.
 */
export function formatSnowLevel(m: number, units: Units): string {
  return m < 0 ? 'below sea level' : formatElevation(m, units);
}

/** An elevation span with one unit, e.g. "10,781–13,051 ft". */
export function formatElevationRange(fromM: number, toM: number, units: Units): string {
  return `${elevationNumber(fromM, units)}–${elevationNumber(toM, units)} ${UNIT_LABEL.elevation[units]}`;
}

/** A daily low and high, e.g. "13° / 23°F". */
export function formatTempRange(lowC: number, highC: number, units: Units): string {
  const [lo, hi] = [lowC, highC].map((c) => Math.round(toDisplay.temp(c, units)));
  return `${lo}° / ${hi}${UNIT_LABEL.temp[units]}`;
}

/** A whole temperature, e.g. "-19°F" or "-28°C". */
export function formatTemp(c: number, units: Units): string {
  return `${Math.round(toDisplay.temp(c, units))}${UNIT_LABEL.temp[units]}`;
}

/** A whole wind speed, e.g. "15 mph" or "24 km/h". */
export function formatWind(kph: number, units: Units): string {
  return `${Math.round(toDisplay.speed(kph, units))} ${UNIT_LABEL.speed[units]}`;
}

/** Distance to a tenth, e.g. "1.6 mi". */
export function formatDistance(km: number, units: Units): string {
  return `${toDisplay.distance(km, units).toFixed(1)} ${UNIT_LABEL.distance[units]}`;
}

export type ConfidenceLevel = 'High' | 'Medium' | 'Low';

const CONFIDENCE_TEXT = { high: 'High', medium: 'Medium', low: 'Low' } as const satisfies Record<string, ConfidenceLevel>;

/** The blend's stored label for display; null when it has none (hourly rows, or no ensemble and one model). */
export function confidenceLevel(label: keyof typeof CONFIDENCE_TEXT | null | undefined): ConfidenceLevel | null {
  return label ? CONFIDENCE_TEXT[label] : null;
}

// ---------------------------------------------------------------------------
// NWS Area Forecast Discussion
// ---------------------------------------------------------------------------

export interface AfdBlock {
  kind: 'heading' | 'text';
  text: string;
}

/** ".KEY MESSAGES..." / ".DISCUSSION /Through Sunday/..." → "Key messages" / "Discussion (through Sunday)". */
const AFD_HEADING = /^\.([A-Z][A-Z0-9 ]*?)\s*(?:\/([^/]*)\/)?\s*\.\.\.\s*(.*)$/;
const DAY_NAMES = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g;
/** Lowercase, keeping day names capitalized: "THROUGH SUNDAY" → "through Sunday". */
const lowerKeepingDays = (s: string) => s.toLowerCase().replace(DAY_NAMES, (d) => d.charAt(0).toUpperCase() + d.slice(1));
const sentenceCase = (s: string) => {
  const lower = lowerKeepingDays(s);
  return lower.charAt(0).toUpperCase() + lower.slice(1);
};

/**
 * Split an AFD into headings and paragraphs: the transmission header (before the first ".SECTION...")
 * and "Issued at" lines are dropped, "&&"/"$$" end sections, and hard-wrapped lines are rejoined.
 * Bullets ("- ...") stay one block each.
 */
export function parseAfd(text: string): { office: string | null; blocks: AfdBlock[] } {
  const office = /National Weather Service (.+)/.exec(text)?.[1].trim() ?? null;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => AFD_HEADING.test(l.trim()));
  const blocks: AfdBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'text', text: para.join(' ') });
    para = [];
  };

  for (const raw of start === -1 ? [] : lines.slice(start)) {
    const line = raw.trim();
    const heading = AFD_HEADING.exec(line);
    if (heading) {
      flush();
      const [, name, qualifier, rest] = heading;
      blocks.push({ kind: 'heading', text: sentenceCase(name) + (qualifier ? ` (${lowerKeepingDays(qualifier)})` : '') });
      if (rest) para.push(rest);
    } else if (line === '' || line === '&&' || line === '$$') {
      flush();
    } else if (/^Issued at /i.test(line)) {
      continue;
    } else if (line.startsWith('- ')) {
      flush();
      para.push(line);
    } else {
      para.push(line);
    }
  }
  flush();
  return { office, blocks };
}

/** The first ~`maxChars` characters of the parsed blocks, ending at a word boundary with "…". */
export function afdExcerpt(blocks: readonly AfdBlock[], maxChars = 600): { blocks: AfdBlock[]; truncated: boolean } {
  const out: AfdBlock[] = [];
  let used = 0;
  for (const b of blocks) {
    const room = maxChars - used;
    if (room <= 0) return { blocks: out, truncated: true };
    if (b.text.length <= room) {
      out.push(b);
      used += b.text.length;
      continue;
    }
    // A heading with no room for its text would dangle; stop before it.
    if (b.kind === 'heading') return { blocks: out, truncated: true };
    const cut = b.text.slice(0, room);
    const space = cut.lastIndexOf(' ');
    out.push({ kind: b.kind, text: `${(space > room / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…` });
    return { blocks: out, truncated: true };
  }
  return { blocks: out, truncated: false };
}
