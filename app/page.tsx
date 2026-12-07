import Link from "next/link";
import { Suspense } from "react";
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
import { formatElevationRange, formatSnow, formatSnowRange } from "@/lib/format";
import { getResortRankings, HEADLINE_BAND } from "@/lib/queries";
import { getUnits } from "@/lib/units-server";

const BAND_LABEL = { base: "Base", mid: "Mid", summit: "Summit" } as const;

const updatedFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
      <header className="mb-8 flex flex-col gap-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl">
          Colorado snow forecast
        </h1>
        <p className="max-w-2xl text-muted-foreground">
          Resorts ranked by expected snow over the next 72 hours at mid-mountain. Ranges run from the 10th to the
          90th percentile of the ensemble forecasts.{" "}
          <Link href="/methodology" className="underline underline-offset-4 hover:text-foreground">
            How it works
          </Link>
        </p>
      </header>
      <Suspense fallback={<RankingsSkeleton />}>
        <Rankings />
      </Suspense>
    </main>
  );
}

async function Rankings() {
  const [units, { resorts, computedAt }] = await Promise.all([getUnits(), getResortRankings()]);
  if (resorts.length === 0) return <p className="text-muted-foreground">No resorts yet.</p>;

  return (
    <>
      {computedAt && (
        <p className="-mt-6 mb-6 text-sm text-muted-foreground">Updated {updatedFormat.format(computedAt)}</p>
      )}
      <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {resorts.map((resort, i) => (
          <li key={resort.slug} className="contents">
            <Card className="relative transition-shadow hover:ring-foreground/25 has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring">
              <CardHeader>
                <CardDescription className="tabular-nums">
                  #{i + 1} · {formatElevationRange(resort.baseElevM, resort.summitElevM, units)}
                </CardDescription>
                <CardTitle className="text-lg">
                  {/* The link covers the whole card. */}
                  <Link href={`/resorts/${resort.slug}`} className="outline-none after:absolute after:inset-0">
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
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Next 72 hours</p>
                  <p className="text-2xl font-semibold tabular-nums">
                    {resort.next72h ? formatSnowRange(resort.next72h, units) : "No forecast yet"}
                  </p>
                  {resort.next24h && (
                    <p className="text-sm text-muted-foreground tabular-nums">
                      Next 24 h: {formatSnowRange(resort.next24h, units)}
                    </p>
                  )}
                </div>

                <dl className="grid grid-cols-3 gap-2 border-t pt-3 text-sm">
                  {resort.bands.map((b) => (
                    <div key={b.band}>
                      <dt className={b.band === HEADLINE_BAND ? "font-medium" : "text-muted-foreground"}>
                        {BAND_LABEL[b.band]}
                      </dt>
                      <dd className="tabular-nums">{b.next72h ? formatSnow(b.next72h.p50Cm, units) : "–"}</dd>
                    </div>
                  ))}
                </dl>
              </CardContent>
            </Card>
          </li>
        ))}
      </ol>
    </>
  );
}

function RankingsSkeleton() {
  return (
    <ol aria-busy className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="h-52 animate-pulse rounded-xl bg-muted" />
      ))}
    </ol>
  );
}
