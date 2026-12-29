import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatElevation, formatSnowTenths, formatTemp, formatWind } from "@/lib/format";
import { NOW_BANDS, type Now, type NowBand } from "@/lib/observed/now";
import { toDisplay, type Units } from "@/lib/units";

const BAND_LABEL = { base: "Base", summit: "Summit" } as const;
const SOURCE_LABEL = { measured: "Measured", forecast: "Forecast" } as const;
const SOURCE_VARIANT = { measured: "secondary", forecast: "outline" } as const;
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

type Unknown = { known: false; value: "—"; reason: string };
type TempSource = keyof typeof SOURCE_LABEL;

export interface NowText {
  label: string;
  elevation: string;
  temp: { known: true; value: string; source: TempSource; chip: string; detail: string } | Unknown;
  /** Null where the wind chill formula isn't defined. */
  windChill: string | null;
  wind: { known: true; value: string } | Unknown;
  sky: { known: true; value: string } | Unknown;
  snowLastHour: { known: true; value: string; detail: string } | Unknown;
}

const unknown = (reason: string): Unknown => ({ known: false, value: "—", reason });

/** "7–8 AM MST", or "11 AM–12 PM MST" across noon. */
function hourSpan(from: string, to: string, timeZone: string): string {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", timeZoneName: "short" });
  const parts = (iso: string) => Object.fromEntries(format.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  const [a, b] = [parts(from), parts(to)];
  const start = a.dayPeriod === b.dayPeriod ? a.hour : `${a.hour} ${a.dayPeriod}`;
  return `${start}–${b.hour} ${b.dayPeriod} ${b.timeZoneName}`;
}

/** What one band shows: "-4°F", "Measured", "Copper Mountain SNOTEL, 10,499 ft, at 8:00 AM MST"…; "—" and why. */
export function nowText(band: NowBand, units: Units, timeZone: string): NowText {
  const { temp, wind, sky, snowLastHour } = band;
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", timeZoneName: "short" });

  let tempText: NowText["temp"];
  if (!temp.known) tempText = unknown(temp.reason);
  else {
    const detail =
      temp.source === "measured"
        ? `${temp.station} SNOTEL, ${formatElevation(temp.stationElevM, units)}, at ${time.format(new Date(temp.asOf))}`
        : `Model blend for ${hourSpan(temp.from, temp.to, timeZone)}`;
    tempText = { known: true, value: formatTemp(temp.c, units), source: temp.source, chip: SOURCE_LABEL[temp.source], detail };
  }

  let windText: NowText["wind"];
  if (!wind.known) windText = unknown(wind.reason);
  else {
    const calm = Math.round(toDisplay.speed(wind.kph, units)) === 0;
    const direction = wind.dirDeg === null ? "" : `${COMPASS[Math.round(wind.dirDeg / 22.5) % 16]} `;
    const gusts = wind.gustKph === null ? "" : `, gusts ${formatWind(wind.gustKph, units)}`;
    windText = { known: true, value: `${calm ? "Calm" : direction + formatWind(wind.kph, units)}${gusts}` };
  }

  return {
    label: BAND_LABEL[band.band],
    elevation: formatElevation(band.elevM, units),
    temp: tempText,
    windChill: band.windChillC === null ? null : formatTemp(band.windChillC, units),
    wind: windText,
    sky: sky.known ? { known: true, value: sky.cloudPct === null ? sky.label : `${sky.label}, ${sky.cloudPct}% cloud` } : unknown(sky.reason),
    snowLastHour: snowLastHour.known
      ? {
          known: true,
          value: formatSnowTenths(snowLastHour.cm, units),
          detail: `Model estimate for ${hourSpan(snowLastHour.from, snowLastHour.to, timeZone)}`,
        }
      : unknown(snowLastHour.reason),
  };
}

/** Base and summit right now: temperature (measured or forecast), wind chill, wind, sky and the last hour's snow. */
export function NowCard({ now, units, timeZone }: { now: Now; units: Units; timeZone: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Now</CardTitle>
        <CardDescription>
          Temperature is measured when a SNOTEL station near the band&apos;s elevation has a recent reading, and
          forecast otherwise. Wind and sky are the model blend for this hour.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid gap-6 sm:grid-cols-2 sm:gap-8">
          {NOW_BANDS.map((band) => (
            <BandNow key={band} text={nowText(now[band], units, timeZone)} />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function BandNow({ text }: { text: NowText }) {
  const { temp, wind, sky, snowLastHour: snow } = text;
  return (
    <section aria-label={`${text.label} now`} className="flex flex-col gap-3">
      <h3 className="flex items-baseline justify-between gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <span>{text.label}</span>
        <span className="tabular-nums normal-case tracking-normal">{text.elevation}</span>
      </h3>
      <div className="flex flex-col items-start gap-1">
        <div className="flex items-center gap-2">
          <span className="text-3xl font-semibold tabular-nums">{temp.value}</span>
          {temp.known && <Badge variant={SOURCE_VARIANT[temp.source]}>{temp.chip}</Badge>}
        </div>
        <span className="text-xs text-muted-foreground">{temp.known ? temp.detail : temp.reason}</span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {text.windChill && <Row label="Wind chill" value={text.windChill} note={null} />}
        <Row label="Wind" value={wind.value} note={wind.known ? null : wind.reason} />
        <Row label="Sky" value={sky.value} note={sky.known ? null : sky.reason} />
        <Row label="Snow, last hour" value={snow.value} note={snow.known ? snow.detail : snow.reason} />
      </dl>
    </section>
  );
}

function Row({ label, value, note }: { label: string; value: string; note: string | null }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex flex-col">
        <span className="tabular-nums">{value}</span>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </dd>
    </>
  );
}
