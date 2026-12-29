/**
 * Conditions now at the base and summit, as the resort page's Now card and /api/resorts/[slug]/conditions
 * show them: JSON-safe, each value with its source and time, or the reason there is none. An unknown value
 * has no number, so nothing downstream can show it as 0.
 *
 * Temperature is a SNOTEL reading when a station is current and near the band's elevation, otherwise the
 * blend's for this hour. SNOTEL doesn't measure wind, so wind, gusts and sky always come from the blend.
 * Snow in the last hour is the blend archive's hour that just ended.
 */
import { SKY_LABEL } from '../weather/sky';
import { windChillC } from '../weather/wind-chill';

export const NOW_BANDS = ['base', 'summit'] as const;
export type NowBandName = (typeof NOW_BANDS)[number];

/** A station reading is current while it is younger than this. */
export const MEASURED_MAX_AGE_H = 2;
/**
 * A station reading stands for a band only within this many metres of it: 300 m is about 2 °C at the
 * standard lapse rate of 6.5 °C/km. Farther away, the station reads a different temperature from the
 * band's, and the blend's temperature for the band's own elevation is the better number.
 */
export const MAX_MEASURED_ELEV_DIFF_M = 300;

/** The blended_forecast hourly row covering now. */
export interface BlendHour {
  validStart: Date;
  tempC: number | null;
  windKph: number | null;
  gustKph: number | null;
  windDirDeg: number | null;
  cloudPct: number | null;
  weatherCode: number | null;
}

export interface NowPoint {
  elevM: number;
  hour: BlendHour | null;
  /** The blend_archive row for the hour that just ended (validTime is its end). */
  lastHour: { validTime: Date; snowCm: number } | null;
}

/** One of the resort's SNOTEL stations, with its latest reading that has a temperature. */
export interface StationTemp {
  name: string;
  elevM: number;
  weight: number;
  reading: { observedAt: Date; tempC: number } | null;
}

export interface NowInput {
  now: Date;
  points: Record<NowBandName, NowPoint>;
  stations: readonly StationTemp[];
}

type Unknown = { known: false; reason: string };
/** The hour a forecast value covers, ISO start and end. */
type Hour = { from: string; to: string };

export type NowTemp =
  | { known: true; c: number; source: 'measured'; station: string; stationElevM: number; asOf: string }
  | ({ known: true; c: number; source: 'forecast' } & Hour)
  | Unknown;
export type NowWind = ({ known: true; kph: number; gustKph: number | null; dirDeg: number | null } & Hour) | Unknown;
export type NowSky = ({ known: true; code: number; label: string; cloudPct: number | null } & Hour) | Unknown;
export type NowSnow = ({ known: true; cm: number } & Hour) | Unknown;

export interface NowBand {
  band: NowBandName;
  elevM: number;
  temp: NowTemp;
  /** °C, from the temperature shown and the sustained wind; null where the formula isn't defined. */
  windChillC: number | null;
  wind: NowWind;
  sky: NowSky;
  snowLastHour: NowSnow;
}

export type Now = Record<NowBandName, NowBand>;

const HOUR_MS = 3_600_000;
const NO_HOUR = 'No forecast for this hour yet';
const tenth = (x: number) => Math.round(x * 10) / 10;
const hourFrom = (start: Date): Hour => ({
  from: start.toISOString(),
  to: new Date(start.getTime() + HOUR_MS).toISOString(),
});

/** The current station nearest the band in elevation (higher weight on a tie), if it is near enough. */
function measuredAt(elevM: number, stations: readonly StationTemp[], now: Date) {
  const off = (s: StationTemp) => Math.abs(s.elevM - elevM);
  const [nearest] = stations
    .flatMap((s) =>
      s.reading && now.getTime() - s.reading.observedAt.getTime() < MEASURED_MAX_AGE_H * HOUR_MS
        ? [{ station: s, reading: s.reading }]
        : [],
    )
    .sort((a, b) => off(a.station) - off(b.station) || b.station.weight - a.station.weight);
  return nearest && off(nearest.station) <= MAX_MEASURED_ELEV_DIFF_M ? nearest : null;
}

function tempOf(point: NowPoint, stations: readonly StationTemp[], now: Date): NowTemp {
  const measured = measuredAt(point.elevM, stations, now);
  if (measured) {
    const { station, reading } = measured;
    return {
      known: true,
      c: tenth(reading.tempC),
      source: 'measured',
      station: station.name,
      stationElevM: station.elevM,
      asOf: reading.observedAt.toISOString(),
    };
  }
  const { hour } = point;
  if (hour?.tempC != null) return { known: true, c: tenth(hour.tempC), source: 'forecast', ...hourFrom(hour.validStart) };
  return { known: false, reason: `No current station reading within ${MAX_MEASURED_ELEV_DIFF_M} m, and no forecast temperature` };
}

function windOf({ hour }: NowPoint): NowWind {
  if (!hour) return { known: false, reason: NO_HOUR };
  if (hour.windKph === null) return { known: false, reason: 'No model has wind for this hour' };
  return {
    known: true,
    kph: tenth(hour.windKph),
    gustKph: hour.gustKph === null ? null : tenth(hour.gustKph),
    dirDeg: hour.windDirDeg === null ? null : Math.round(hour.windDirDeg),
    ...hourFrom(hour.validStart),
  };
}

function skyOf({ hour }: NowPoint): NowSky {
  if (!hour) return { known: false, reason: NO_HOUR };
  if (hour.weatherCode === null) return { known: false, reason: 'No model has a weather code for this hour' };
  const label = SKY_LABEL[hour.weatherCode];
  if (!label) return { known: false, reason: `Unrecognized weather code ${hour.weatherCode}` };
  const cloudPct = hour.cloudPct === null ? null : Math.round(hour.cloudPct);
  return { known: true, code: hour.weatherCode, label, cloudPct, ...hourFrom(hour.validStart) };
}

function snowLastHourOf({ lastHour }: NowPoint): NowSnow {
  if (!lastHour) return { known: false, reason: 'No model history for the last hour' };
  return { known: true, cm: tenth(lastHour.snowCm), ...hourFrom(new Date(lastHour.validTime.getTime() - HOUR_MS)) };
}

function bandOf(band: NowBandName, point: NowPoint, input: NowInput): NowBand {
  const temp = tempOf(point, input.stations, input.now);
  const wind = windOf(point);
  const chill = temp.known && wind.known ? windChillC(temp.c, wind.kph) : null;
  return {
    band,
    elevM: point.elevM,
    temp,
    windChillC: chill === null ? null : tenth(chill),
    wind,
    sky: skyOf(point),
    snowLastHour: snowLastHourOf(point),
  };
}

export function buildNow(input: NowInput): Now {
  return { base: bandOf('base', input.points.base, input), summit: bandOf('summit', input.points.summit, input) };
}
