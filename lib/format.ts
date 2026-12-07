/**
 * Display formatting. Data is metric (cm, m); pages show US units (in, ft).
 */

export const CM_PER_IN = 2.54;
export const FT_PER_M = 3.28084;

export const cmToIn = (cm: number) => cm / CM_PER_IN;
export const mToFt = (m: number) => m * FT_PER_M;

export interface SnowRange {
  p10Cm: number;
  p50Cm: number;
  p90Cm: number;
}

/**
 * "likely 8 in (5–12)": P50 in whole inches, with the P10–P90 range when it differs from P50 once
 * rounded. Under half an inch reads "likely < 1 in", and a dry forecast "none expected".
 */
export function formatSnowRange({ p10Cm, p50Cm, p90Cm }: SnowRange): string {
  const [p10, p50, p90] = [p10Cm, p50Cm, p90Cm].map((cm) => Math.round(cmToIn(cm)));
  const range = p10 !== p50 || p90 !== p50 ? ` (${p10}–${p90})` : '';
  if (p50 >= 1) return `likely ${p50} in${range}`;
  if (p50Cm > 0 || p90 >= 1) return `likely < 1 in${range}`;
  return 'none expected';
}

/** Whole inches, e.g. "8 in"; "< 1 in" for a trace, "0 in" when dry. */
export function formatInches(cm: number): string {
  const inches = Math.round(cmToIn(cm));
  if (inches >= 1) return `${inches} in`;
  return cm > 0 ? '< 1 in' : '0 in';
}

const feet = (m: number) => Math.round(mToFt(m)).toLocaleString('en-US');

/** Elevation in feet with a thousands separator, e.g. "13,050 ft". */
export function formatFeet(m: number): string {
  return `${feet(m)} ft`;
}

/** An elevation span with one unit, e.g. "10,781–13,051 ft". */
export function formatFeetRange(fromM: number, toM: number): string {
  return `${feet(fromM)}–${feet(toM)} ft`;
}

export const mmToIn = (mm: number) => mm / 25.4;
export const cToF = (c: number) => (c * 9) / 5 + 32;
export const kmToMi = (km: number) => km / 1.609344;

/** "5–12 in" from P10/P90 (cm), or null when they round to the same inch. */
export function formatRangeIn(p10Cm: number, p90Cm: number): string | null {
  const [lo, hi] = [p10Cm, p90Cm].map((cm) => Math.round(cmToIn(cm)));
  return lo === hi ? null : `${lo}–${hi} in`;
}

export type ConfidenceLevel = 'High' | 'Medium' | 'Low';

/** Confidence (0–1) as a label: High ≥ 0.6, Medium ≥ 0.3, else Low. Null without an ensemble. */
export function confidenceLevel(confidence: number | null): ConfidenceLevel | null {
  if (confidence === null) return null;
  if (confidence >= 0.6) return 'High';
  if (confidence >= 0.3) return 'Medium';
  return 'Low';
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
