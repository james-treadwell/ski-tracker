import { describe, expect, it, vi } from 'vitest';

vi.mock('./db/client', () => ({ db: {} }));
const { BLEND_STALE_KEY, blendProblem, composeEmail, decideAlerts, jobKey, jobProblem, REMIND_H } = await import('./alerts');
type RunSummary = import('./jobs/run').RunSummary;
type OpenAlert = import('./alerts').OpenAlert;

const NOW = new Date('2026-12-09T20:00:00Z');
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

const run = (over: Partial<RunSummary>): RunSummary => ({
  runId: 1,
  source: 'open-meteo',
  model: 'hrrr',
  initTime: null,
  status: 'ok',
  callsUsed: 60,
  rows: 100,
  durationMs: 900,
  ...over,
});

describe('jobProblem', () => {
  it('is null when every run succeeded', () => {
    expect(jobProblem('short-range', [run({}), run({ source: 'blend', model: null })])).toBeNull();
  });

  it('lists each failed run with its error', () => {
    const p = jobProblem('short-range', [run({}), run({ runId: 7, status: 'error', model: 'nbm', error: 'Open-Meteo 429' })]);
    expect(p).toEqual({ key: 'job:short-range', summary: 'short-range failed: open-meteo/nbm', details: ['open-meteo/nbm (run 7): Open-Meteo 429'] });
  });

  it('reports a crash even with no runs', () => {
    expect(jobProblem('global', [], new Error('connection refused'))).toMatchObject({ key: 'job:global', summary: 'global crashed' });
  });
});

describe('blendProblem', () => {
  it('is null up to 3 hours old', () => {
    expect(blendProblem(ago(3), NOW)).toBeNull();
  });

  it('flags a blend over 3 hours old or missing', () => {
    expect(blendProblem(ago(3.5), NOW)?.summary).toBe('Blend is 3.5 h old');
    expect(blendProblem(null, NOW)?.summary).toBe('Blend is missing');
  });
});

describe('decideAlerts', () => {
  const failing = { key: jobKey('short-range'), summary: 'short-range failed: open-meteo/hrrr', details: [] };
  const stale = { key: BLEND_STALE_KEY, summary: 'Blend is 4.0 h old', details: [] };
  const scope = [jobKey('short-range'), BLEND_STALE_KEY];
  const open = (key: string, sentHoursAgo: number, openedHoursAgo = sentHoursAgo): OpenAlert => ({
    key,
    openedAt: ago(openedHoursAgo),
    lastSentAt: ago(sentHoursAgo),
    summary: 'earlier summary',
  });

  it('alerts once when a problem starts', () => {
    expect(decideAlerts([failing, stale], [], scope, NOW).map((i) => i.kind)).toEqual(['new', 'new']);
  });

  it('stays quiet while an open problem was emailed recently, then reminds', () => {
    expect(decideAlerts([failing], [open(failing.key, 1)], scope, NOW)).toEqual([]);
    const [reminder] = decideAlerts([failing], [open(failing.key, REMIND_H, 10)], scope, NOW);
    expect(reminder).toMatchObject({ kind: 'reminder', openedAt: ago(10) });
  });

  it('resolves open alerts in scope that are no longer problems', () => {
    expect(decideAlerts([], [open(failing.key, 1)], scope, NOW)).toEqual([
      { kind: 'resolved', key: failing.key, summary: 'earlier summary', openedAt: ago(1) },
    ]);
  });

  it('leaves other jobs’ alerts alone', () => {
    expect(decideAlerts([], [open(jobKey('global'), 1)], scope, NOW)).toEqual([]);
  });
});

describe('composeEmail', () => {
  it('uses one subject line for one item', () => {
    const { subject, text } = composeEmail(
      [{ kind: 'new', problem: { key: 'job:nws', summary: 'nws failed: nws-afd', details: ['nws-afd (run 3): 503'] }, openedAt: NOW }],
      NOW,
      'https://example.test/admin',
    );
    expect(subject).toBe('[Snowcast] nws failed: nws-afd');
    expect(text).toContain('- nws-afd (run 3): 503');
    expect(text).toContain('Ingest health: https://example.test/admin');
  });

  it('combines several items into one email', () => {
    const { subject, text } = composeEmail(
      [
        { kind: 'reminder', problem: { key: BLEND_STALE_KEY, summary: 'Blend is 9.0 h old', details: [] }, openedAt: ago(9) },
        { kind: 'resolved', key: 'job:short-range', summary: 'short-range failed: open-meteo/hrrr', openedAt: ago(2) },
      ],
      NOW,
      null,
    );
    expect(subject).toBe('[Snowcast] 2 alerts: Still failing: Blend is 9.0 h old; Resolved: short-range failed: open-meteo/hrrr');
    expect(text).toContain('(for 9.0 h)');
    expect(text).toContain('Open for 2.0 h');
    expect(text).not.toContain('Ingest health');
  });
});
