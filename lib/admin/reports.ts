/**
 * Manual resort report entry: form parsing and validation (pure; the Server Action does the I/O).
 * Amounts are typed in the admin's display units and stored in cm. The report time is typed as a
 * wall-clock time at the resort and stored in UTC.
 */
import { z } from 'zod';
import { CM_PER_IN, type Units } from '../units';

/** Upper bounds (cm) that catch typos such as an extra digit or the wrong unit. */
export const MAX_CM = { new24h: 60 * CM_PER_IN, new48h: 100 * CM_PER_IN, baseDepth: 400 * CM_PER_IN } as const;
/** Reports may be backdated this far, and dated at most this far ahead (clock skew). */
const MAX_AGE_MS = 365 * 86_400_000;
const MAX_AHEAD_MS = 60 * 60_000;

// ---------------------------------------------------------------------------
// Time zones
// ---------------------------------------------------------------------------

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** How far `timeZone`'s wall clock is ahead of UTC at instant `utcMs`. */
function offsetMs(utcMs: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(utcMs)
      .map((p) => [p.type, p.value]),
  );
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return wall - Math.floor(utcMs / 1000) * 1000;
}

/**
 * A `<input type="datetime-local">` value (YYYY-MM-DDTHH:mm) read as wall-clock time in `timeZone`.
 * Null if malformed. A time that doesn't exist (spring-forward gap) lands an hour later.
 */
export function zonedLocalToUtc(local: string, timeZone: string): Date | null {
  const m = local.match(LOCAL_INPUT);
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (Number.isNaN(wall)) return null;
  // Two passes: the first guess's offset can be off by the DST change near the answer.
  let utc = wall - offsetMs(wall, timeZone);
  utc = wall - offsetMs(utc, timeZone);
  return new Date(utc);
}

/** `now` as a datetime-local value in `timeZone`, for the form's default. */
export function utcToZonedLocal(now: Date, timeZone: string): string {
  const local = new Date(now.getTime() + offsetMs(now.getTime(), timeZone));
  return local.toISOString().slice(0, 16);
}

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------

export interface ReportFields {
  reportedAt: string;
  new24h: string;
  new48h: string;
  baseDepth: string;
  source: string;
  units: string;
}

export interface ParsedReport {
  reportedAt: Date;
  new24hCm: number | null;
  new48hCm: number | null;
  baseDepthCm: number | null;
  source: string;
}

export type ReportField = keyof ReportFields | 'resortId';
export type ParseResult = { ok: true; report: ParsedReport } | { ok: false; errors: Partial<Record<ReportField | 'form', string>> };

const amount = z
  .string()
  .trim()
  .transform((s) => (s === '' ? null : Number(s)))
  .refine((n) => n === null || (Number.isFinite(n) && n >= 0), 'Enter a number, 0 or more.');

const Fields = z.object({
  reportedAt: z.string().trim(),
  new24h: amount,
  new48h: amount,
  baseDepth: amount,
  source: z.string().trim().max(100, 'Keep it under 100 characters.'),
  units: z.enum(['us', 'metric']),
});

const round1 = (x: number) => Math.round(x * 10) / 10;

/** Validate the form for a resort in `timeZone`. Every problem is reported at once, per field. */
export function parseReport(fields: ReportFields, timeZone: string, now = new Date()): ParseResult {
  const parsed = Fields.safeParse(fields);
  if (!parsed.success) {
    const errors: Partial<Record<ReportField | 'form', string>> = {};
    for (const issue of parsed.error.issues) errors[(issue.path[0] as ReportField) ?? 'form'] ??= issue.message;
    return { ok: false, errors };
  }
  const f = parsed.data;
  const toCm = (x: number | null) => (x === null ? null : round1((f.units as Units) === 'us' ? x * CM_PER_IN : x));
  const report: ParsedReport = {
    reportedAt: zonedLocalToUtc(f.reportedAt, timeZone) ?? new Date(NaN),
    new24hCm: toCm(f.new24h),
    new48hCm: toCm(f.new48h),
    baseDepthCm: toCm(f.baseDepth),
    source: f.source || 'manual',
  };

  const errors: Partial<Record<ReportField | 'form', string>> = {};
  const t = report.reportedAt.getTime();
  if (Number.isNaN(t)) errors.reportedAt = 'Enter a date and time.';
  else if (t > now.getTime() + MAX_AHEAD_MS) errors.reportedAt = 'That’s in the future.';
  else if (t < now.getTime() - MAX_AGE_MS) errors.reportedAt = 'That’s more than a year ago.';

  const unit = f.units === 'us' ? 'in' : 'cm';
  const tooBig = (cm: number | null, max: number) =>
    cm !== null && cm > max ? `That’s more than ${Math.round(f.units === 'us' ? max / CM_PER_IN : max)} ${unit}; check the units.` : null;
  errors.new24h ??= tooBig(report.new24hCm, MAX_CM.new24h) ?? undefined;
  errors.new48h ??= tooBig(report.new48hCm, MAX_CM.new48h) ?? undefined;
  errors.baseDepth ??= tooBig(report.baseDepthCm, MAX_CM.baseDepth) ?? undefined;
  if (report.new24hCm !== null && report.new48hCm !== null && report.new48hCm < report.new24hCm) {
    errors.new48h ??= 'The 48-hour total can’t be less than the 24-hour total.';
  }
  if (report.new24hCm === null && report.new48hCm === null && report.baseDepthCm === null) {
    errors.form = 'Enter at least one amount.';
  }

  const problems = Object.fromEntries(Object.entries(errors).filter(([, v]) => v));
  return Object.keys(problems).length ? { ok: false, errors: problems } : { ok: true, report };
}
