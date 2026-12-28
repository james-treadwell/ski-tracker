import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatSnow } from "@/lib/format";
import { WINDOWS, type Window } from "@/lib/observed/estimate";
import type { PastSnow, PastSnowSource, PastSnowWindow } from "@/lib/observed/past-snow";
import type { Units } from "@/lib/units";

const WINDOW_LABEL = { "24h": "Past 24 h", "72h": "Past 72 h", "7d": "Past 7 days" } as const satisfies Record<Window, string>;
const SOURCE_LABEL = {
  report: "Resort report",
  snotel: "SNOTEL",
  model: "Model estimate",
} as const satisfies Record<PastSnowSource, string>;
const SOURCE_VARIANT = { report: "default", snotel: "secondary", model: "outline" } as const satisfies Record<
  PastSnowSource,
  "default" | "secondary" | "outline"
>;

export type PastSnowText =
  | { known: true; amount: string; source: PastSnowSource; chip: string; asOf: string; detail: string }
  | { known: false; amount: "—"; reason: string };

/** What one window shows: "8 in", "SNOTEL", "as of Mon, 2:00 PM MST"; or "—" and why. */
export function pastSnowText(w: PastSnowWindow, units: Units, timeZone: string): PastSnowText {
  if (!w.known) return { known: false, amount: "—", reason: w.reason };
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(w.asOf));
  return {
    known: true,
    amount: formatSnow(w.snowCm, units),
    source: w.source,
    chip: SOURCE_LABEL[w.source],
    asOf: `as of ${time}`,
    detail: w.detail,
  };
}

/** Observed new snow over the past 24 h, 72 h and 7 days, each with its source and time. */
export function PastSnowSummary({ pastSnow, units, timeZone }: { pastSnow: PastSnow; units: Units; timeZone: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent snowfall</CardTitle>
        <CardDescription>Observed new snow, and where each number comes from.</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-4 sm:grid-cols-3">
          {(Object.keys(WINDOWS) as Window[]).map((window) => {
            const text = pastSnowText(pastSnow[window], units, timeZone);
            return (
              <div key={window} className="flex flex-col gap-1">
                <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{WINDOW_LABEL[window]}</dt>
                <dd className="flex flex-col items-start gap-1">
                  <span className="text-2xl font-semibold tabular-nums sm:text-3xl">{text.amount}</span>
                  {text.known ? (
                    <>
                      <Badge variant={SOURCE_VARIANT[text.source]}>{text.chip}</Badge>
                      <span className="text-xs text-muted-foreground">
                        {text.asOf} · {text.detail}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-muted-foreground">{text.reason}</span>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      </CardContent>
    </Card>
  );
}
