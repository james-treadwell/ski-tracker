import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { AlertTriangle, CheckCircle2, Clock, MinusCircle } from "lucide-react";
import { ReportForm } from "@/components/report-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isAdmin } from "@/lib/admin/auth";
import {
  getRecentReports,
  getRecentRuns,
  getResortOptions,
  getSourceStatuses,
  type Health,
} from "@/lib/admin/health";
import { utcToZonedLocal } from "@/lib/admin/reports";
import { type DayUsage, OPEN_METEO_DAILY_LIMIT, SHARES, openMeteoUsage } from "@/lib/budget";
import { formatSnow } from "@/lib/format";
import { getRecentPromotionPlans } from "@/lib/promotion";
import type { Units } from "@/lib/units";
import { getUnits } from "@/lib/units-server";

export const metadata: Metadata = {
  title: "Admin",
  robots: { index: false, follow: false },
};

/** Every resort is in Colorado; job times read most naturally in Mountain time. */
const ADMIN_TZ = "America/Denver";
const RUNS_SHOWN = 50;
const REPORTS_SHOWN = 10;
const PLANS_SHOWN = 3;

const HEALTH = {
  ok: { label: "OK", variant: "secondary", Icon: CheckCircle2 },
  failing: { label: "Last run failed", variant: "destructive", Icon: AlertTriangle },
  stale: { label: "Stale", variant: "destructive", Icon: Clock },
  never: { label: "No success in 14 days", variant: "outline", Icon: MinusCircle },
} as const satisfies Record<Health, { label: string; variant: "secondary" | "destructive" | "outline"; Icon: unknown }>;

const when = new Intl.DateTimeFormat("en-US", {
  timeZone: ADMIN_TZ,
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** "4 min", "3 h 05 min", "2 d 4 h". */
function formatAge(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${String(min % 60).padStart(2, "0")} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

const sourceLabel = (source: string, model: string | null) => (model && model !== source ? `${source} · ${model}` : source);

export default function AdminPage() {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-8 sm:gap-8 sm:px-6 sm:py-10">
      <header className="flex flex-col gap-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl">Admin</h1>
        <p className="text-muted-foreground">Resort reports and ingest health. Times are Mountain time.</p>
      </header>
      {/* Per request: the auth header, the units cookie and live database reads. */}
      <Suspense fallback={<AdminSkeleton />}>
        <AdminBody />
      </Suspense>
    </main>
  );
}

function AdminSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-6">
      <div className="h-72 animate-pulse rounded-xl bg-muted" />
      <div className="h-96 animate-pulse rounded-xl bg-muted" />
    </div>
  );
}

async function AdminBody() {
  // proxy.ts already checked; checking here too keeps the data safe if its matcher ever changes.
  if (!isAdmin((await headers()).get("authorization"))) {
    return <p className="text-muted-foreground">Sign-in required. Reload the page to sign in.</p>;
  }
  // With partial prefetching, headers() can resolve during a prefetch; the clock and the live reads
  // below should wait for a real request.
  await connection();
  const now = new Date();
  const [units, resorts, reports, statuses, runs, usage, plans] = await Promise.all([
    getUnits(),
    getResortOptions(),
    getRecentReports(REPORTS_SHOWN),
    getSourceStatuses(now),
    getRecentRuns(RUNS_SHOWN),
    openMeteoUsage(now),
    getRecentPromotionPlans(PLANS_SHOWN),
  ]);

  return (
    <>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Add a resort report</CardTitle>
            <CardDescription>Fill in whichever amounts the resort reported. Amounts are in your units.</CardDescription>
          </CardHeader>
          <CardContent>
            <ReportForm resorts={resorts} units={units} defaultReportedAt={utcToZonedLocal(now, ADMIN_TZ)} />
          </CardContent>
        </Card>
        <RecentReports reports={reports} units={units} />
      </div>
      <HealthCard statuses={statuses} now={now} usage={usage} />
      <PromotionsCard plans={plans} />
      <RunsCard runs={runs} now={now} />
    </>
  );
}

function RecentReports({ reports, units }: { reports: Awaited<ReturnType<typeof getRecentReports>>; units: Units }) {
  const amount = (cm: number | null) => (cm == null ? "–" : formatSnow(cm, units));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent reports</CardTitle>
        <CardDescription>The latest {REPORTS_SHOWN}, newest first.</CardDescription>
      </CardHeader>
      <CardContent>
        {reports.length === 0 ? (
          <p className="text-sm text-muted-foreground">No reports yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Resort</TableHead>
                <TableHead>Reported</TableHead>
                <TableHead className="text-right">24 h</TableHead>
                <TableHead className="text-right">48 h</TableHead>
                <TableHead className="text-right">Base</TableHead>
                <TableHead className="hidden sm:table-cell">Source</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reports.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{r.resort}</TableCell>
                  <TableCell className="tabular-nums">{when.format(r.reportedAt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{amount(r.new24hCm)}</TableCell>
                  <TableCell className="text-right tabular-nums">{amount(r.new48hCm)}</TableCell>
                  <TableCell className="text-right tabular-nums">{amount(r.baseDepthCm)}</TableCell>
                  <TableCell className="hidden text-muted-foreground sm:table-cell">{r.source}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function HealthBadge({ health }: { health: Health }) {
  const { label, variant, Icon } = HEALTH[health];
  return (
    <Badge variant={variant}>
      <Icon aria-hidden />
      {label}
    </Badge>
  );
}

function HealthCard({
  statuses,
  now,
  usage,
}: {
  statuses: Awaited<ReturnType<typeof getSourceStatuses>>;
  now: Date;
  usage: DayUsage;
}) {
  const problems = statuses.filter((s) => s.health !== "ok").length;
  const overBudget = usage.scheduled > SHARES.scheduled;
  const n = (x: number) => x.toLocaleString("en-US");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Last success by job</CardTitle>
        <CardDescription>
          {problems === 0 ? "Everything has succeeded on schedule." : `${problems} source${problems === 1 ? "" : "s"} need a look.`}{" "}
          Stale means a success is overdue by more than one run.
          <span className={`mt-1 block tabular-nums ${overBudget ? "font-medium text-destructive" : ""}`}>
            Open-Meteo today (UTC): {n(usage.total)} of {n(OPEN_METEO_DAILY_LIMIT)} calls; scheduled {n(usage.scheduled)} of{" "}
            {n(SHARES.scheduled)}
            {overBudget ? " (over, so short-range is skipping odd hours)" : ""}, on-demand {n(usage.onDemand)} of {n(SHARES.on_demand)}.
          </span>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="hidden sm:table-cell">Job</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Health</TableHead>
              <TableHead>Last success</TableHead>
              <TableHead className="hidden sm:table-cell">Last run</TableHead>
              <TableHead className="hidden md:table-cell">Expected</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {statuses.map((s) => (
              <TableRow key={`${s.source}/${s.model}`}>
                <TableCell className="hidden sm:table-cell">{s.job}</TableCell>
                <TableCell>
                  {sourceLabel(s.source, s.model)}
                  <span className="block text-xs text-muted-foreground sm:hidden">{s.job}</span>
                </TableCell>
                <TableCell>
                  <HealthBadge health={s.health} />
                </TableCell>
                <TableCell className="tabular-nums">
                  {s.lastOk ? (
                    <>
                      {when.format(s.lastOk)}
                      <span className="text-muted-foreground"> · {formatAge(now.getTime() - s.lastOk.getTime())} ago</span>
                    </>
                  ) : (
                    "–"
                  )}
                </TableCell>
                <TableCell className="hidden tabular-nums sm:table-cell">
                  {s.lastRun ? `${when.format(s.lastRun)} · ${s.lastStatus}` : "–"}
                </TableCell>
                <TableCell className="hidden text-muted-foreground md:table-cell">
                  {s.everyH === 24 ? "daily" : `every ${s.everyH === 1 ? "hour" : `${s.everyH} h`}`}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function PromotionsCard({ plans }: { plans: Awaited<ReturnType<typeof getRecentPromotionPlans>> }) {
  const n = (x: number) => Math.round(x).toLocaleString("en-US");
  const list = (rows: { name: string; detail: string }[]) =>
    rows.length === 0 ? <span className="text-muted-foreground">none</span> : rows.map((r) => `${r.name} (${r.detail})`).join(", ");
  const views = (r: { name: string; views: number }) => ({ name: r.name, detail: `${r.views} view${r.views === 1 ? "" : "s"}` });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tier promotions</CardTitle>
        <CardDescription>
          The last {PLANS_SHOWN} nightly plans, newest first. Ranked by page views over 14 days; applied only when
          TIER_PROMOTION_MODE is apply.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {plans.length === 0 ? (
          <p className="text-sm text-muted-foreground">No plans yet.</p>
        ) : (
          <ul className="flex flex-col gap-4 text-sm">
            {plans.map(({ id, createdAt, applied, plan }) => (
              <li key={id} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium tabular-nums">{createdAt ? when.format(createdAt) : plan.day}</span>
                  <Badge variant={applied ? "secondary" : "outline"}>{applied ? "Applied" : "Dry run"}</Badge>
                </div>
                <p className="tabular-nums text-muted-foreground">
                  Projected {n(plan.projectedBefore)} → {n(plan.projectedAfter)} scheduled calls/day of {n(plan.target)} (
                  {plan.trackedBefore} → {plan.trackedAfter} tracked); measured yesterday{" "}
                  {plan.measuredYesterday === null ? "unknown" : n(plan.measuredYesterday)}
                </p>
                <p>Promotions: {list(plan.promotions.map(views))}</p>
                <p>
                  Demotions:{" "}
                  {list(plan.demotions.map((r) => ({ name: r.name, detail: r.lastViewed ? `last viewed ${r.lastViewed}` : "never viewed" })))}
                </p>
                <p>Left out: {list(plan.leftOut.map(views))}</p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function RunsCard({ runs, now }: { runs: Awaited<ReturnType<typeof getRecentRuns>>; now: Date }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Last {RUNS_SHOWN} ingest runs</CardTitle>
        <CardDescription>Newest first. Select an error to see all of it.</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Started</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Source</TableHead>
              <TableHead className="text-right">Duration</TableHead>
              <TableHead className="hidden text-right sm:table-cell">Calls</TableHead>
              <TableHead>Error</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="tabular-nums">{when.format(r.startedAt)}</TableCell>
                <TableCell>
                  <RunStatus status={r.status} />
                </TableCell>
                <TableCell>{sourceLabel(r.source, r.model)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {r.finishedAt
                    ? formatDuration(r.finishedAt.getTime() - r.startedAt.getTime())
                    : `${formatAge(now.getTime() - r.startedAt.getTime())} so far`}
                </TableCell>
                <TableCell className="hidden text-right tabular-nums sm:table-cell">{r.callsUsed}</TableCell>
                <TableCell className="max-w-xs whitespace-normal">
                  {r.error ? (
                    <details>
                      <summary className="cursor-pointer truncate text-destructive">{r.error.slice(0, 80)}</summary>
                      <pre className="mt-2 max-h-60 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
                        {r.error}
                      </pre>
                    </details>
                  ) : (
                    <span className="text-muted-foreground">–</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function RunStatus({ status }: { status: string }) {
  if (status === "ok") return <Badge variant="secondary"><CheckCircle2 aria-hidden />OK</Badge>;
  if (status === "error") return <Badge variant="destructive"><AlertTriangle aria-hidden />Error</Badge>;
  return <Badge variant="outline"><Clock aria-hidden />{status === "running" ? "Running" : status}</Badge>;
}
