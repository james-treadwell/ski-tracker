'use client';

import { useActionState } from 'react';
import { addReport, type ReportFormState } from '@/app/admin/actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ReportField } from '@/lib/admin/reports';
import { UNIT_LABEL, type Units } from '@/lib/units';

interface Props {
  resorts: { id: number; name: string }[];
  units: Units;
  /** Now at the resorts, as a datetime-local value (rendered on the server so it can't mismatch). */
  defaultReportedAt: string;
}

const initialState: ReportFormState = { status: 'idle', attempt: 0 };

/** Manual resort report entry. Amounts are typed in the admin's display units. */
export function ReportForm({ resorts, units, defaultReportedAt }: Props) {
  const [state, action, pending] = useActionState(addReport, initialState);
  const unit = UNIT_LABEL.snow[units];
  const v = state.values ?? {};
  const err = (field: ReportField) => state.errors?.[field];

  const field = (name: ReportField, label: string, input: React.ReactNode) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={name}>{label}</Label>
      {input}
      {err(name) && (
        <p id={`${name}-error`} className="text-sm text-destructive">
          {err(name)}
        </p>
      )}
    </div>
  );
  const invalid = (name: ReportField) =>
    err(name) ? { 'aria-invalid': true, 'aria-describedby': `${name}-error` } : {};

  return (
    // key: remount on every result so defaults come from what was typed (error) or reset (saved).
    <form key={state.attempt} action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="units" value={units} />
      <div className="grid gap-4 sm:grid-cols-2">
        {field(
          'resortId',
          'Resort',
          <select
            id="resortId"
            name="resortId"
            required
            defaultValue={v.resortId ?? ''}
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm"
            {...invalid('resortId')}
          >
            <option value="" disabled>
              Choose a resort
            </option>
            {resorts.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>,
        )}
        {field(
          'reportedAt',
          'Reported at (resort time)',
          <Input id="reportedAt" name="reportedAt" type="datetime-local" required defaultValue={v.reportedAt ?? defaultReportedAt} {...invalid('reportedAt')} />,
        )}
        {field(
          'new24h',
          `New snow, 24 h (${unit})`,
          <Input id="new24h" name="new24h" type="number" inputMode="decimal" min={0} step="any" defaultValue={v.new24h ?? ''} {...invalid('new24h')} />,
        )}
        {field(
          'new48h',
          `New snow, 48 h (${unit})`,
          <Input id="new48h" name="new48h" type="number" inputMode="decimal" min={0} step="any" defaultValue={v.new48h ?? ''} {...invalid('new48h')} />,
        )}
        {field(
          'baseDepth',
          `Base depth (${unit})`,
          <Input id="baseDepth" name="baseDepth" type="number" inputMode="decimal" min={0} step="any" defaultValue={v.baseDepth ?? ''} {...invalid('baseDepth')} />,
        )}
        {field(
          'source',
          'Source',
          <Input id="source" name="source" maxLength={100} placeholder="manual" defaultValue={v.source ?? ''} {...invalid('source')} />,
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save report'}
        </Button>
        <p role="status" aria-live="polite" className={state.status === 'error' ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
          {state.errors?.form ?? state.message}
        </p>
      </div>
    </form>
  );
}
