import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ArrowLeft, ExternalLink, Mountain } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ForecastPlaceholder, ForecastRefresh, RefreshNote } from "@/components/forecast-refresh";
import { HourlySnowChart, type HourlyPoint } from "@/components/hourly-snow-chart";
import { NowCard } from "@/components/now-card";
import { PastSnowSummary } from "@/components/past-snow";
import {
  afdExcerpt,
  confidenceLevel,
  formatDistance,
  formatElevation,
  formatElevationRange,
  formatPrecip,
  formatSnow,
  formatSnowChange,
  formatSnowLevel,
  formatSnowSpan,
  formatSnowTenths,
  formatTempRange,
  parseAfd,
  type ConfidenceLevel,
} from "@/lib/format";
import type { Units } from "@/lib/units";
import { getUnits } from "@/lib/units-server";
import {
  getResortConditions,
  getResortDiscussion,
  getResortForecast,
  getResortModels,
  getResortSlugs,
  HEADLINE_BAND,
  isSlug,
} from "@/lib/queries";

type Forecast = NonNullable<Awaited<ReturnType<typeof getResortForecast>>>;
type Models = NonNullable<Awaited<ReturnType<typeof getResortModels>>>;
type Conditions = NonNullable<Awaited<ReturnType<typeof getResortConditions>>>;
type Discussion = NonNullable<Awaited<ReturnType<typeof getResortDiscussion>>>;
type Band = Forecast["bands"][number];

const BAND_LABEL = { base: "Base", mid: "Mid-mountain", summit: "Summit" } as const;
const BAND_TAB = { base: "Base", mid: "Mid", summit: "Summit" } as const;
const PERIOD_LABEL: Record<string, string> = {
  "24h": "Next 24 h",
  "48h": "Next 48 h",
  "72h": "Next 72 h",
  "5d": "Next 5 days",
  "10d": "Next 10 days",
};
const PERIODS = ["24h", "48h", "72h", "5d", "10d"] as const;
const MODEL_LABEL: Record<string, string> = {
  hrrr: "HRRR",
  nbm: "NBM",
  gfs: "GFS",
  ecmwf: "ECMWF",
  icon: "ICON",
  gem: "GEM",
};
const CONFIDENCE_VARIANT = { High: "default", Medium: "secondary", Low: "outline" } as const satisfies Record<
  ConfidenceLevel,
  "default" | "secondary" | "outline"
>;
const OBSERVED_DAYS = 7;
/** North American Public Avalanche Danger Scale, with its standard colors. */
const AVY_DANGER = {
  1: { label: "Low", color: "#50b848" },
  2: { label: "Moderate", color: "#fff200" },
  3: { label: "Considerable", color: "#f7941e" },
  4: { label: "High", color: "#ed1c24" },
  5: { label: "Extreme", color: "#231f20" },
} as const satisfies Record<number, { label: string; color: string }>;
const AVY_CENTER: Record<string, { name: string; url: string }> = {
  CAIC: { name: "CAIC", url: "https://avalanche.state.co.us/" },
};
const AFD_EXCERPT_CHARS = 600;

const afdUrl = (office: string) =>
  `https://forecast.weather.gov/product.php?site=NWS&issuedby=${office}&product=AFD&format=txt&version=1&glossary=0`;

export async function generateStaticParams() {
  return getResortSlugs();
}

export async function generateMetadata({ params }: PageProps<"/resorts/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const forecast = isSlug(slug) ? await getResortForecast(slug) : null;
  return { title: forecast ? `${forecast.resort.name} snow forecast` : "Resort not found" };
}

export default async function ResortPage({ params }: PageProps<"/resorts/[slug]">) {
  const { slug } = await params;
  if (!isSlug(slug)) notFound();
  // Cached; checked here so the name is in the prerendered shell.
  const forecast = await getResortForecast(slug);
  if (!forecast) notFound();

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8 sm:gap-8 sm:px-6 sm:py-10">
      <header className="flex flex-col gap-2">
        <Link
          href="/"
          className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden />
          All resorts
        </Link>
        <h1 className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl">{forecast.resort.name}</h1>
      </header>
      {/* Everything with a number depends on the reader's units (a cookie), so it streams per request. */}
      <Suspense fallback={<ResortSkeleton />}>
        <ResortBody slug={slug} />
      </Suspense>
    </main>
  );
}

async function ResortBody({ slug }: { slug: string }) {
  const [units, forecast, models, conditions, discussion] = await Promise.all([
    getUnits(),
    getResortForecast(slug),
    getResortModels(slug),
    getResortConditions(slug),
    getResortDiscussion(slug),
  ]);
  if (!forecast) notFound();

  const { resort } = forecast;
  const tz = resort.timezone;
  const updated = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  // An on-demand resort whose first forecast hasn't been fetched (or couldn't be, yet).
  const awaitingFirst = resort.tier === "on_demand" && !forecast.computedAt;

  return (
    <ForecastRefresh slug={slug}>
      <p className="-mt-4 text-muted-foreground tabular-nums sm:-mt-6">
        {formatElevationRange(resort.baseElevM, resort.summitElevM, units)}
        {forecast.computedAt && (
          <>
            {" "}
            · Updated {updated.format(forecast.computedAt)}
            <RefreshNote />
          </>
        )}
      </p>
      {/* Reads the clock, so it waits for the request instead of rendering into a prefetch. */}
      <Suspense fallback={null}>
        <AvalancheDanger rating={conditions?.avalanche ?? null} timeZone={tz} />
      </Suspense>

      {awaitingFirst ? (
        <ForecastPlaceholder />
      ) : forecast.bands.length === 0 ? (
        <p className="text-muted-foreground">No forecast points for this resort yet.</p>
      ) : (
        <Tabs defaultValue={HEADLINE_BAND}>
          <TabsList aria-label="Elevation band">
            {forecast.bands.map((b) => (
              <TabsTrigger key={b.band} value={b.band}>
                {BAND_TAB[b.band]}
                <span className="text-muted-foreground tabular-nums">{formatElevation(b.elevM, units)}</span>
              </TabsTrigger>
            ))}
          </TabsList>
          {forecast.bands.map((b) => (
            <TabsContent key={b.band} value={b.band} className="mt-4 flex flex-col gap-6">
              <HeroTotals band={b} units={units} />
              <HourlyCard band={b} timeZone={tz} units={units} />
              <ModelsCard band={b} models={models} timeZone={tz} units={units} />
            </TabsContent>
          ))}
        </Tabs>
      )}

      {conditions?.now && <NowCard now={conditions.now} units={units} timeZone={tz} />}
      {/* On-demand resorts have no hourly SNOTEL or steady model history, so their past snow is mostly unknown. */}
      {conditions && resort.tier === "tracked" && (
        <PastSnowSummary pastSnow={conditions.pastSnow} units={units} timeZone={tz} />
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <DiscussionCard discussion={discussion} timeZone={tz} />
        <ObservedCard conditions={conditions} units={units} />
      </div>
    </ForecastRefresh>
  );
}

function ResortSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-6">
      <div className="h-5 w-64 animate-pulse rounded bg-muted" />
      <div className="h-8 w-72 animate-pulse rounded-lg bg-muted" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="h-32 animate-pulse rounded-xl bg-muted" />
        ))}
      </div>
      <div className="h-96 animate-pulse rounded-xl bg-muted" />
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Today's backcountry danger for the zone around the resort; nothing if there's no rating for today. */
async function AvalancheDanger({ rating, timeZone }: { rating: Conditions["avalanche"]; timeZone: string }) {
  await connection();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (!rating || rating.date !== today || !(rating.level in AVY_DANGER)) return null;
  const danger = AVY_DANGER[rating.level as keyof typeof AVY_DANGER];
  const center = AVY_CENTER[rating.centerId] ?? { name: rating.centerId, url: "https://avalanche.org/" };
  return (
    <p className="-mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm sm:-mt-6">
      <Mountain className="size-4 text-muted-foreground" aria-hidden />
      <span className="text-muted-foreground">Backcountry avalanche danger today:</span>
      <span className="flex items-center gap-1.5 font-medium">
        <span
          className="inline-block size-3 rounded-sm ring-1 ring-foreground/20"
          style={{ backgroundColor: danger.color }}
          aria-hidden
        />
        {rating.level} – {danger.label}
      </span>
      <a
        href={center.url}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center gap-1 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        {center.name} forecast
        <ExternalLink className="size-3.5" aria-hidden />
      </a>
    </p>
  );
}

function ConfidenceBadge({ label }: { label: Band["totals"][number]["confidenceLevel"] }) {
  const level = confidenceLevel(label);
  if (!level) return null;
  return <Badge variant={CONFIDENCE_VARIANT[level]}>{level} confidence</Badge>;
}

/** The five totals for one band: P50, P10–P90 range and confidence. */
function HeroTotals({ band, units }: { band: Band; units: Units }) {
  if (band.totals.length === 0) {
    return <p className="text-muted-foreground">No blended totals for this band yet.</p>;
  }
  return (
    <section aria-label={`${BAND_LABEL[band.band]} snow totals`}>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {PERIODS.map((period) => {
          const t = band.totals.find((r) => r.period === period);
          return (
            <Card key={period} size="sm">
              <CardContent className="flex flex-col gap-1">
                <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {PERIOD_LABEL[period]}
                </dt>
                <dd className="flex flex-col gap-1.5">
                  {t?.snowP50Cm != null ? (
                    <>
                      <span className="text-2xl font-semibold tabular-nums sm:text-3xl">{formatSnow(t.snowP50Cm, units)}</span>
                      <span className="text-sm text-muted-foreground tabular-nums">
                        {t.snowP10Cm != null && t.snowP90Cm != null
                          ? (formatSnowSpan(t.snowP10Cm, t.snowP90Cm, units) ?? "No range")
                          : "No range"}
                      </span>
                      <ConfidenceBadge label={t.confidenceLevel} />
                    </>
                  ) : (
                    <span className="text-muted-foreground">–</span>
                  )}
                </dd>
              </CardContent>
            </Card>
          );
        })}
      </dl>
    </section>
  );
}

function HourlyCard({ band, timeZone, units }: { band: Band; timeZone: string; units: Units }) {
  const hours: HourlyPoint[] = band.hourly.map((h) => ({
    t: h.validStart.getTime(),
    snowCm: h.snowP50Cm ?? 0,
    snowLevelM: h.snowLevelM ?? null,
  }));
  const hourFormat = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric" });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Next 72 hours, hour by hour</CardTitle>
        <CardDescription>
          Blended snowfall (most likely amount) and the snow level. Below the snow level, precipitation falls as rain.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {hours.length === 0 ? (
          <p className="text-muted-foreground">No hourly forecast yet.</p>
        ) : (
          <>
            <HourlySnowChart
              hours={hours}
              bandLabel={BAND_LABEL[band.band]}
              bandElevM={band.elevM}
              timeZone={timeZone}
              units={units}
            />
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                Show as a table
              </summary>
              <Table className="mt-2">
                <TableHeader>
                  <TableRow>
                    <TableHead>Hour</TableHead>
                    <TableHead className="text-right">Snowfall</TableHead>
                    <TableHead className="text-right">Snow level</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {hours.map((h) => (
                    <TableRow key={h.t}>
                      <TableCell>{hourFormat.format(h.t)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatSnowTenths(h.snowCm, units)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {h.snowLevelM === null ? "–" : formatSnowLevel(h.snowLevelM, units)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </details>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Each model's own totals for this band next to the blend. */
function ModelsCard({
  band,
  models,
  timeZone,
  units,
}: {
  band: Band;
  models: Models | null;
  timeZone: string;
  units: Units;
}) {
  const runFormat = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric" });
  const modelBand = models?.bands.find((b) => b.band === band.band);
  const cell = (cm: number | null | undefined) => (cm == null ? "–" : formatSnow(cm, units));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Model comparison</CardTitle>
        <CardDescription>
          What each model forecasts here on its own. The blend weights them by lead time
          {models?.weights.source === "model_skill"
            ? ", leaning toward the models that have matched SNOTEL best here over the last 30 days"
            : " (starting weights until there's verification history)"}
          .
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Model</TableHead>
              <TableHead className="hidden sm:table-cell">Run</TableHead>
              {PERIODS.map((p) => (
                <TableHead key={p} className="text-right">
                  {p}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow className="font-medium">
              <TableCell>Blend</TableCell>
              <TableCell className="hidden text-muted-foreground sm:table-cell">–</TableCell>
              {PERIODS.map((p) => (
                <TableCell key={p} className="text-right tabular-nums">
                  {cell(band.totals.find((t) => t.period === p)?.snowP50Cm)}
                </TableCell>
              ))}
            </TableRow>
            {(modelBand?.models ?? []).map((m) => (
              <TableRow key={m.model}>
                <TableCell>{MODEL_LABEL[m.model] ?? m.model}</TableCell>
                <TableCell className="hidden text-muted-foreground tabular-nums sm:table-cell">
                  {m.issuedAt ? runFormat.format(m.issuedAt) : "–"}
                </TableCell>
                {PERIODS.map((p) => (
                  <TableCell key={p} className="text-right tabular-nums">
                    {cell(m.totals.find((t) => t.period === p)?.snowCm)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {(modelBand?.models.length ?? 0) === 0 && (
          <p className="mt-2 text-sm text-muted-foreground">No model runs in the last 48 hours.</p>
        )}
      </CardContent>
    </Card>
  );
}

function DiscussionCard({ discussion, timeZone }: { discussion: Discussion | null; timeZone: string }) {
  const issued = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  const parsed = discussion ? parseAfd(discussion.text) : null;
  const excerpt = parsed ? afdExcerpt(parsed.blocks, AFD_EXCERPT_CHARS) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>NWS forecast discussion</CardTitle>
        {discussion && (
          <CardDescription>
            {parsed?.office ?? discussion.office} · issued {issued.format(discussion.issuedAt)}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm leading-relaxed">
        {!discussion || !excerpt || excerpt.blocks.length === 0 ? (
          <p className="text-muted-foreground">No discussion available.</p>
        ) : (
          <>
            {excerpt.blocks.map((b, i) =>
              b.kind === "heading" ? (
                <p key={i} className="font-medium">
                  {b.text}
                </p>
              ) : (
                <p key={i}>{b.text}</p>
              ),
            )}
            <a
              href={afdUrl(discussion.office)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex w-fit items-center gap-1 font-medium underline-offset-4 hover:underline"
            >
              Read the full discussion on weather.gov
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** The nearest SNOTEL station's last 7 days. */
function ObservedCard({ conditions, units }: { conditions: Conditions | null; units: Units }) {
  const [station, ...others] = conditions?.stations ?? [];
  const dayFormat = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
  // Days are newest first; each row's depth change needs the day before it.
  const days = station?.days.slice(0, OBSERVED_DAYS).map((d, i) => {
    const prev = station.days[i + 1];
    const change = d.depthCm != null && prev?.depthCm != null && prev.date === previousDate(d.date)
      ? d.depthCm - prev.depthCm
      : null;
    return { ...d, change };
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Observed, last {OBSERVED_DAYS} days</CardTitle>
        {station && (
          <CardDescription>
            {station.name} SNOTEL · {formatElevation(station.elevM, units)} · {formatDistance(station.distanceKm, units)} away
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {!station || !days?.length ? (
          <p className="text-sm text-muted-foreground">No SNOTEL observations for this resort.</p>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Day</TableHead>
                  <TableHead className="text-right">Depth</TableHead>
                  <TableHead className="text-right">Change</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Precip</TableHead>
                  <TableHead className="text-right">Low / high</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {days.map((d) => (
                  <TableRow key={d.date}>
                    <TableCell>{dayFormat.format(new Date(`${d.date}T00:00:00Z`))}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.depthCm == null ? "–" : formatSnow(d.depthCm, units)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.change == null ? "–" : formatSnowChange(d.change, units)}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">
                      {d.precipMm == null ? "–" : formatPrecip(d.precipMm, units)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.tminC == null || d.tmaxC == null
                        ? "–"
                        : formatTempRange(d.tminC, d.tmaxC, units)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="text-xs text-muted-foreground">
              Change is the day-over-day snow depth change, which settling can make negative.
              {others.length > 0 && <> Also nearby: {others.map((s) => s.name).join(", ")}.</>}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** "2026-12-05" → "2026-12-04". */
function previousDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}
