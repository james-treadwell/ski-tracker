import Link from "next/link";
import { Snowflake } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatFeetRange, formatInches, formatSnowRange } from "@/lib/format";
import { getResortRankings, HEADLINE_BAND } from "@/lib/queries";

const BAND_LABEL = { base: "Base", mid: "Mid", summit: "Summit" } as const;

const updatedFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

export default async function Home() {
  const { resorts, computedAt } = await getResortRankings();

  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-6">
      <header className="mb-8 flex flex-col gap-2">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">
          Snowcast
        </h1>
        <p className="max-w-2xl text-muted-foreground">
          Colorado resorts ranked by expected snow over the next 72 hours at
          mid-mountain. Ranges run from the 10th to the 90th percentile of the
          ensemble forecasts.
        </p>
        {computedAt && (
          <p className="text-sm text-muted-foreground">
            Updated {updatedFormat.format(computedAt)}
          </p>
        )}
      </header>

      {resorts.length === 0 ? (
        <p className="text-muted-foreground">No resorts yet.</p>
      ) : (
        <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {resorts.map((resort, i) => (
            <li key={resort.slug} className="contents">
              <Card className="relative transition-shadow hover:ring-foreground/25 has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring">
                <CardHeader>
                  <CardDescription className="tabular-nums">
                    #{i + 1} ·{" "}
                    {formatFeetRange(resort.baseElevM, resort.summitElevM)}
                  </CardDescription>
                  <CardTitle className="text-lg">
                    {/* The link covers the whole card. */}
                    <Link
                      href={`/resorts/${resort.slug}`}
                      className="outline-none after:absolute after:inset-0"
                    >
                      {resort.name}
                    </Link>
                  </CardTitle>
                  {resort.powder && (
                    <CardAction>
                      <Badge>
                        <Snowflake data-icon="inline-start" aria-hidden />
                        Powder
                      </Badge>
                    </CardAction>
                  )}
                </CardHeader>

                <CardContent className="flex flex-col gap-4">
                  <div>
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      Next 72 hours
                    </p>
                    <p className="text-2xl font-semibold tabular-nums">
                      {resort.next72h
                        ? formatSnowRange(resort.next72h)
                        : "No forecast yet"}
                    </p>
                    {resort.next24h && (
                      <p className="text-sm text-muted-foreground tabular-nums">
                        Next 24 h: {formatSnowRange(resort.next24h)}
                      </p>
                    )}
                  </div>

                  <dl className="grid grid-cols-3 gap-2 border-t pt-3 text-sm">
                    {resort.bands.map((b) => (
                      <div key={b.band}>
                        <dt
                          className={
                            b.band === HEADLINE_BAND
                              ? "font-medium"
                              : "text-muted-foreground"
                          }
                        >
                          {BAND_LABEL[b.band]}
                        </dt>
                        <dd className="tabular-nums">
                          {b.next72h ? formatInches(b.next72h.p50Cm) : "–"}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </CardContent>
              </Card>
            </li>
          ))}
        </ol>
      )}
    </main>
  );
}
