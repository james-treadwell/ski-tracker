/**
 * Observed new snow over the past 24 h, 72 h and 7 days, from the best source a resort has:
 *
 * 1. its own report, under REPORT_MAX_AGE_H old (24 h only, the one window a report states);
 * 2. its SNOTEL stations' hourly snow depth, as a weight-renormalized mean over stations with enough hours;
 * 3. the blend archive at its mid point: the sum of the forecast's next-hour snow, hour by hour, once its rows
 *    cover MIN_ARCHIVE_COVERAGE of the window (a partial sum would read as too little snow).
 *
 * SNOTEL depth comes in whole inches, flickers by 1 in for hours and has one-hour dropouts, and new snow
 * settles, so net depth change undercounts. depthGainCm smooths with a centered 3 h median, then each hour
 * adds its rise above the highest smoothed depth of the LOOKBACK_H hours before it, when that rise is
 * between MIN_RISE_CM and MAX_RISE_CM. On Dec 2026 data at 9 Colorado stations this lands within 2 in or
 * 25% of the chart rise in all 1,617 hourly-stepped 72 h windows.
 */

export const WINDOWS = { '24h': 24, '72h': 72, '7d': 168 } as const;
export type Window = keyof typeof WINDOWS;

export const REPORT_MAX_AGE_H = 18;
/** A station counts for a window only when this share of the window's hours have a depth. */
export const MIN_COVERAGE = 0.8;
/** The blend archive counts for a window only when it has a row for this share of the window's hours. */
export const MIN_ARCHIVE_COVERAGE = 0.9;
export const LOOKBACK_H = 12;
/**
 * Depth comes in whole inches, stored as 2.5 or 2.6 cm a step. Where a neighbor is missing (the newest hour,
 * a gap) the median is the mean of two readings, so a rise can be a half step of 1.25 or 1.3 cm; 0.75 in
 * makes every half step wait for the next reading instead of counting by rounding.
 */
export const MIN_RISE_CM = 1.9;
/** 6 in in one hour is a sensor jump, not snowfall. */
export const MAX_RISE_CM = 15.24;
/** Hours of depth before a window's start that depthGainCm reads: the lookback plus the median's neighbor. */
export const DEPTH_LEAD_H = LOOKBACK_H + 1;

const HOUR_S = 3600;
const HOUR_MS = HOUR_S * 1000;

export interface DepthReading {
  /** Unix seconds, on the hour, UTC. */
  t: number;
  depthCm: number | null;
}

export interface StationSeries {
  weight: number;
  hours: readonly DepthReading[];
}

export interface ReportInput {
  reportedAt: Date;
  new24hCm: number | null;
}

export interface ArchiveHour {
  /** Unix seconds, end of the hour. */
  validTime: number;
  snowCm: number;
}

export interface EstimateInput {
  now: Date;
  report: ReportInput | null;
  stations: readonly StationSeries[];
  archive: readonly ArchiveHour[];
}

/**
 * A window's new snow and when its data is from (asOf: unix seconds of the newest depth reading or archive
 * hour used), or why there is none: 'snotel-gaps' when stations are linked but none had enough hours,
 * 'model-partial' when the archive has rows but too few, 'no-source' when there is neither.
 */
export type NewSnow =
  | { source: 'report'; cm: number; reportedAt: Date }
  | { source: 'snotel'; cm: number; stations: number; asOf: number }
  | { source: 'blend'; cm: number; hours: number; of: number; asOf: number }
  | { source: 'none'; cm: null; reason: 'no-source' | 'snotel-gaps' }
  | { source: 'none'; cm: null; reason: 'model-partial'; hours: number; of: number };

const notNull = (x: number | null): x is number => x !== null;

/**
 * New snow (cm) at one station over the hours in (fromS, toS], both on the hour. Null when fewer than
 * MIN_COVERAGE of those hours have a depth. Reads up to DEPTH_LEAD_H hours before fromS.
 */
export function depthGainCm(hours: readonly DepthReading[], fromS: number, toS: number): number | null {
  const depth = new Map(hours.map((h) => [h.t, h.depthCm]));
  const raw = (t: number) => depth.get(t) ?? null;

  const windowHours = (toS - fromS) / HOUR_S;
  let covered = 0;
  for (let t = fromS + HOUR_S; t <= toS; t += HOUR_S) if (raw(t) !== null) covered++;
  if (covered < MIN_COVERAGE * windowHours) return null;

  const smoothed = new Map<number, number | null>();
  for (let t = fromS - LOOKBACK_H * HOUR_S; t <= toS; t += HOUR_S) {
    const x = raw(t);
    if (x === null) {
      smoothed.set(t, null);
      continue;
    }
    const v = [raw(t - HOUR_S), x, raw(t + HOUR_S)].filter(notNull).sort((a, b) => a - b);
    smoothed.set(t, v.length === 3 ? v[1] : (v[0] + v[v.length - 1]) / 2);
  }

  let gain = 0;
  for (let t = fromS + HOUR_S; t <= toS; t += HOUR_S) {
    const s = smoothed.get(t);
    if (s == null) continue;
    let prior = -Infinity;
    for (let k = 1; k <= LOOKBACK_H; k++) prior = Math.max(prior, smoothed.get(t - k * HOUR_S) ?? -Infinity);
    const rise = s - prior;
    if (rise >= MIN_RISE_CM && rise <= MAX_RISE_CM) gain += rise;
  }
  return gain;
}

export function estimateNewSnow({ now, report, stations, archive }: EstimateInput): Record<Window, NewSnow> {
  const toS = Math.floor(now.getTime() / HOUR_MS) * HOUR_S;
  const fromReport: NewSnow | null =
    report !== null && report.new24hCm !== null && now.getTime() - report.reportedAt.getTime() < REPORT_MAX_AGE_H * HOUR_MS
      ? { source: 'report', cm: report.new24hCm, reportedAt: report.reportedAt }
      : null;

  const at = (window: Window): NewSnow => {
    if (window === '24h' && fromReport) return fromReport;
    const h = WINDOWS[window];
    const fromS = toS - h * HOUR_S;

    let weight = 0;
    let weighted = 0;
    let used = 0;
    let asOf = -Infinity;
    for (const st of stations) {
      const gain = depthGainCm(st.hours, fromS, toS);
      if (gain === null) continue;
      weight += st.weight;
      weighted += st.weight * gain;
      used++;
      for (const r of st.hours) if (r.depthCm !== null && r.t <= toS) asOf = Math.max(asOf, r.t);
    }
    if (used > 0) return { source: 'snotel', cm: weighted / weight, stations: used, asOf };

    const rows = archive.filter((a) => a.validTime > fromS && a.validTime <= toS);
    if (rows.length >= MIN_ARCHIVE_COVERAGE * h) {
      const cm = rows.reduce((sum, a) => sum + a.snowCm, 0);
      return { source: 'blend', cm, hours: rows.length, of: h, asOf: Math.max(...rows.map((a) => a.validTime)) };
    }
    if (stations.length > 0) return { source: 'none', cm: null, reason: 'snotel-gaps' };
    if (rows.length > 0) return { source: 'none', cm: null, reason: 'model-partial', hours: rows.length, of: h };
    return { source: 'none', cm: null, reason: 'no-source' };
  };

  return { '24h': at('24h'), '72h': at('72h'), '7d': at('7d') };
}

/** Where a value came from, for display: "Resort report (6 h old)", "SNOTEL, 3 stations", … */
export function sourceLabel(e: NewSnow, now = new Date()): string {
  switch (e.source) {
    case 'report':
      return `Resort report (${Math.max(0, Math.floor((now.getTime() - e.reportedAt.getTime()) / HOUR_MS))} h old)`;
    case 'snotel':
      return `SNOTEL, ${e.stations} station${e.stations === 1 ? '' : 's'}`;
    case 'blend':
      return `Forecast archive, ${e.hours} of ${e.of} h`;
    case 'none':
      return e.reason === 'model-partial'
        ? `No data (forecast archive ${e.hours} of ${e.of} h)`
        : e.reason === 'snotel-gaps'
          ? 'No data (SNOTEL gaps)'
          : 'No data';
  }
}
