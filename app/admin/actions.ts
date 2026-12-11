'use server';

import { and, eq } from 'drizzle-orm';
import { updateTag } from 'next/cache';
import { headers } from 'next/headers';
import { isAdmin } from '@/lib/admin/auth';
import { parseReport, type ReportField, type ReportFields } from '@/lib/admin/reports';
import { db } from '@/lib/db/client';
import { isTracked, resortReports, resorts } from '@/lib/db/schema';
import { CONDITIONS_TAG } from '@/lib/queries';

export interface ReportFormState {
  status: 'idle' | 'saved' | 'error';
  message?: string;
  errors?: Partial<Record<ReportField | 'form', string>>;
  /** What was typed, so a failed submit keeps it. */
  values?: Partial<ReportFields & { resortId: string }>;
  /** Changes on every submit, so the form remounts with the right defaults. */
  attempt: number;
}

const text = (form: FormData, key: string) => {
  const v = form.get(key);
  return typeof v === 'string' ? v : '';
};

/** Insert one resort report. Re-checks Basic auth: Server Actions can be posted to any route. */
export async function addReport(prev: ReportFormState, form: FormData): Promise<ReportFormState> {
  const attempt = prev.attempt + 1;
  if (!isAdmin((await headers()).get('authorization'))) {
    return { status: 'error', message: 'Not signed in. Reload the page to sign in again.', attempt };
  }

  const values = {
    resortId: text(form, 'resortId'),
    reportedAt: text(form, 'reportedAt'),
    new24h: text(form, 'new24h'),
    new48h: text(form, 'new48h'),
    baseDepth: text(form, 'baseDepth'),
    source: text(form, 'source'),
    units: text(form, 'units'),
  };
  const fail = (errors: ReportFormState['errors']): ReportFormState => ({
    status: 'error',
    message: 'Not saved. Check the highlighted fields.',
    errors,
    values,
    attempt,
  });

  const resortId = Number(values.resortId);
  const [resort] = Number.isInteger(resortId)
    ? await db
        .select({ id: resorts.id, name: resorts.name, timezone: resorts.timezone })
        .from(resorts)
        .where(and(eq(resorts.id, resortId), isTracked))
    : [];
  if (!resort) return fail({ resortId: 'Choose a resort.' });

  const parsed = parseReport(values, resort.timezone);
  if (!parsed.ok) return fail(parsed.errors);

  await db.insert(resortReports).values({ resortId: resort.id, ...parsed.report });
  // The conditions API serves reports; this also re-renders /admin with the new row.
  updateTag(CONDITIONS_TAG);
  // Keep the resort and source for the next entry; clear the amounts.
  return {
    status: 'saved',
    message: `Saved a report for ${resort.name}.`,
    values: { resortId: values.resortId, source: values.source },
    attempt,
  };
}
