import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink } from "lucide-react";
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
import { HourlySnowChart, type HourlyPoint } from "@/components/hourly-snow-chart";
import {
  afdExcerpt,
  cmToIn,
  confidenceLevel,
  cToF,
  formatFeet,
  formatFeetRange,
  formatInches,
  formatRangeIn,
  kmToMi,
  mmToIn,
  mToFt,
  parseAfd,
  type ConfidenceLevel,
} from "@/lib/format";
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

  const [forecast, models, conditions, discussion] = await Promise.all([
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

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6">
      <header className="flex flex-col gap-2">
        <Link
          href="/"
          className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden />
          All resorts
        </Link>
        <h1 className="font-heading text-3xl font-semibold tracking-tight">{resort.name}</h1>
        <p className="text-muted-foreground tabular-nums">
          {formatFeetRange(resort.baseElevM, resort.summitElevM)}
          {forecast.computedAt && <> · Updated {updated.format(forecast.computedAt)}</>}
        </p>
      </header>

      {forecast.bands.length === 0 ? (
        <p className="text-muted-foreground">No forecast points for this resort yet.</p>
      ) : (
        <Tabs defaultValue={HEADLINE_BAND}>
          <TabsList aria-label="Elevation band">
            {forecast.bands.map((b) => (
              <TabsTrigger key={b.band} value={b.band}>
                {BAND_TAB[b.band]}
                <span className="text-muted-foreground tabular-nums">{formatFeet(b.elevM)}</span>
              </TabsTrigger>
            ))}
          </TabsList>
          {forecast.bands.map((b) => (
            <TabsContent key={b.band} value={b.band} className="mt-4 flex flex-col gap-6">
              <HeroTotals band={b} />
              <HourlyCard band={b} timeZone={tz} />
              <ModelsCard band={b} models={models} timeZone={tz} />
            </TabsContent>
          ))}
        </Tabs>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <DiscussionCard discussion={discussion} timeZone={tz} />
        <ObservedCard conditions={conditions} />
      </div>
    </main>
  );
}

// ---------------------------------------------------------------------------

function ConfidenceBadge({ confidence }: { confidence: number | null }) {
  const level = confidenceLevel(confidence);
  if (!level) return null;
  return <Badge variant={CONFIDENCE_VARIANT[level]}>{level} confidence</Badge>;
}

/** The five totals for one band: P50, P10–P90 range and confidence. */
function HeroTotals({ band }: { band: Band }) {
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
                      <span className="text-3xl font-semibold tabular-nums">{formatInches(t.snowP50Cm)}</span>
                      <span className="text-sm text-muted-foreground tabular-nums">
                        {t.snowP10Cm != null && t.snowP90Cm != null
                          ? (formatRangeIn(t.snowP10Cm, t.snowP90Cm) ?? "No range")
                          : "No range"}
                      </span>
                      <ConfidenceBadge confidence={t.confidence} />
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

function HourlyCard({ band, timeZone }: { band: Band; timeZone: string }) {
  const hours: HourlyPoint[] = band.hourly.map((h) => ({
    t: h.validStart.getTime(),
    snowIn: Math.round(cmToIn(h.snowP50Cm ?? 0) * 100) / 100,
    snowLevelFt: h.snowLevelM == null ? null : Math.round(mToFt(h.snowLevelM)),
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
              bandElevFt={Math.round(mToFt(band.elevM))}
              timeZone={timeZone}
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
                      <TableCell className="text-right tabular-nums">{h.snowIn.toFixed(2)} in</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {h.snowLevelFt === null ? "–" : `${h.snowLevelFt.toLocaleString("en-US")} ft`}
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
function ModelsCard({ band, models, timeZone }: { band: Band; models: Models | null; timeZone: string }) {
  const runFormat = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric" });
  const modelBand = models?.bands.find((b) => b.band === band.band);
  const cell = (cm: number | null | undefined) => (cm == null ? "–" : formatInches(cm));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Model comparison</CardTitle>
        <CardDescription>
          What each model forecasts here on its own. The blend weights them by lead time
          {models?.weights.source === "starting" ? " (starting weights until verification is running)" : ""}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Model</TableHead>
              <TableHead>Run</TableHead>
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
              <TableCell className="text-muted-foreground">–</TableCell>
              {PERIODS.map((p) => (
                <TableCell key={p} className="text-right tabular-nums">
                  {cell(band.totals.find((t) => t.period === p)?.snowP50Cm)}
                </TableCell>
              ))}
            </TableRow>
            {(modelBand?.models ?? []).map((m) => (
              <TableRow key={m.model}>
                <TableCell>{MODEL_LABEL[m.model] ?? m.model}</TableCell>
                <TableCell className="text-muted-foreground tabular-nums">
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
function ObservedCard({ conditions }: { conditions: Conditions | null }) {
  const [station, ...others] = conditions?.stations ?? [];
  const dayFormat = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
  const inches = (v: number | null, digits = 0) => (v == null ? "–" : `${v.toFixed(digits)} in`);
  // Days are newest first; each row's depth change needs the day before it.
  const days = station?.days.slice(0, OBSERVED_DAYS).map((d, i) => {
    const prev = station.days[i + 1];
    const change = d.depthCm != null && prev?.depthCm != null && prev.date === previousDate(d.date)
      ? Math.round(cmToIn(d.depthCm - prev.depthCm))
      : null;
    return { ...d, change };
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Observed, last {OBSERVED_DAYS} days</CardTitle>
        {station && (
          <CardDescription>
            {station.name} SNOTEL · {formatFeet(station.elevM)} · {kmToMi(station.distanceKm).toFixed(1)} mi away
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
                  <TableHead className="text-right">Precip</TableHead>
                  <TableHead className="text-right">Low / high</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {days.map((d) => (
                  <TableRow key={d.date}>
                    <TableCell>{dayFormat.format(new Date(`${d.date}T00:00:00Z`))}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.depthCm == null ? "–" : inches(cmToIn(d.depthCm))}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.change == null ? "–" : `${d.change > 0 ? "+" : d.change < 0 ? "−" : ""}${Math.abs(d.change)} in`}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.precipMm == null ? "–" : inches(mmToIn(d.precipMm), 2)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {d.tminC == null || d.tmaxC == null
                        ? "–"
                        : `${Math.round(cToF(d.tminC))}° / ${Math.round(cToF(d.tmaxC))}°F`}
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
