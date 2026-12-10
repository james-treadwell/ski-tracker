"use client";

import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from "recharts";
import { formatElevation, formatSnowLevel, formatSnowTenths } from "@/lib/format";
import { toDisplay, UNIT_LABEL, type Units } from "@/lib/units";

/** One hour of the blend, metric as stored; the chart converts to the reader's units. */
export interface HourlyPoint {
  /** Start of the hour, unix ms. */
  t: number;
  /** Blended P50 snowfall in the hour, cm. */
  snowCm: number;
  /** Snow level, m (null when no model gave one). */
  snowLevelM: number | null;
}

/** A point in display units, as plotted. */
interface PlotPoint extends HourlyPoint {
  snow: number;
  level: number | null;
}

/** Axis steps per unit: snowfall per hour, and elevation. */
const SNOW_STEPS: Record<Units, number[]> = { us: [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2], metric: [0.1, 0.2, 0.5, 1, 2, 5] };
const LEVEL_STEPS: Record<Units, number[]> = { us: [1000, 2000, 2500, 5000], metric: [250, 500, 1000, 2000] };
const LEVEL_PAD: Record<Units, number> = { us: 500, metric: 150 };

// Validated pair (reference palette slots 1–2); orange is under 3:1 on white, so the legend and the
// table under the chart carry its labels.
const SNOW_COLOR = "#257de0";
const LEVEL_COLOR = "#f47230";
const GRID_COLOR = "#e5e5e5";
const AXIS_TEXT = "#666666";
const REFERENCE_COLOR = "#191919";

const LEFT = "snow";
const RIGHT = "level";

/**
 * A rounded axis: the smallest step from `steps` that covers [lo, hi] in at most `maxTicks` intervals,
 * with the domain snapped to whole steps.
 */
export function niceAxis(lo: number, hi: number, steps: readonly number[], maxTicks = 5) {
  const step = steps.find((s) => Math.ceil(hi / s) - Math.floor(lo / s) <= maxTicks) ?? steps[steps.length - 1];
  const start = Math.floor(lo / step) * step;
  const end = Math.max(Math.ceil(hi / step) * step, start + step);
  const ticks: number[] = [];
  for (let t = start; t <= end + step / 2; t += step) ticks.push(Math.round(t * 1000) / 1000);
  return { domain: [start, end] as [number, number], ticks };
}

/**
 * The snow level as plotted, in display units. Below sea level it sits at 0, the axis floor, rather
 * than running off the bottom of the chart; the tooltip and the table say "below sea level".
 */
export function plotLevel(snowLevelM: number | null, units: Units): number | null {
  return snowLevelM === null ? null : Math.max(0, Math.round(toDisplay.elevation(snowLevelM, units)));
}

export function HourlySnowChart({
  hours,
  bandLabel,
  bandElevM,
  timeZone,
  units,
}: {
  hours: HourlyPoint[];
  bandLabel: string;
  bandElevM: number;
  timeZone: string;
  units: Units;
}) {
  const snowUnit = UNIT_LABEL.snow[units];
  const levelUnit = UNIT_LABEL.elevation[units];
  const bandElev = Math.round(toDisplay.elevation(bandElevM, units));
  const data: PlotPoint[] = hours.map((h) => ({
    ...h,
    snow: Math.round(toDisplay.snow(h.snowCm, units) * 100) / 100,
    level: plotLevel(h.snowLevelM, units),
  }));
  const hourOf = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" });
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" });
  // Midnight ticks name the day; noon ticks just say "noon", so labels stay short on a phone.
  const tickLabel = (t: number) => (Number(hourOf.format(t)) === 0 ? weekday.format(t) : "noon");
  const tooltipTime = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });

  // Ticks at local midnight and noon.
  const ticks = hours.map((h) => h.t).filter((t) => Number(hourOf.format(t)) % 12 === 0);

  const snowAxis = niceAxis(0, Math.max(SNOW_STEPS[units][1] * 2, ...data.map((d) => d.snow)), SNOW_STEPS[units]);
  const levels = data.flatMap((d) => (d.level === null ? [] : [d.level]));
  // Snow levels far below the terrain (very cold air) are real but read as "snow everywhere"; the axis
  // never goes below sea level.
  const levelAxis = niceAxis(
    Math.max(0, Math.min(bandElev, ...levels) - LEVEL_PAD[units]),
    Math.max(bandElev, ...levels) + LEVEL_PAD[units],
    LEVEL_STEPS[units],
  );

  return (
    <figure className="flex flex-col gap-3">
      <figcaption className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted-foreground">
        <span className="flex items-center gap-2">
          <span aria-hidden className="inline-block size-3 rounded-sm" style={{ background: SNOW_COLOR }} />
          Snowfall per hour ({snowUnit}, left axis)
        </span>
        <span className="flex items-center gap-2">
          <span aria-hidden className="inline-block h-0.5 w-4 rounded-full" style={{ background: LEVEL_COLOR }} />
          Snow level ({levelUnit}, right axis)
        </span>
        <span className="flex items-center gap-2">
          <span aria-hidden className="inline-block h-px w-4" style={{ background: REFERENCE_COLOR }} />
          {bandLabel} elevation, {formatElevation(bandElevM, units)}
        </span>
      </figcaption>

      <div className="h-72 w-full">
        {/* Renders in the browser only: it measures its box first, and Recharts' random ids can't be prerendered. */}
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 0, bottom: 0, left: 0 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke={GRID_COLOR} />
            <XAxis
              dataKey="t"
              ticks={ticks}
              tickFormatter={tickLabel}
              tick={{ fill: AXIS_TEXT, fontSize: 11 }}
              tickLine={false}
              axisLine={{ stroke: GRID_COLOR }}
              // Drop ticks that would overlap (narrow screens), keeping the first and last.
              interval="preserveStartEnd"
              minTickGap={8}
            />
            <YAxis
              yAxisId={LEFT}
              domain={snowAxis.domain}
              ticks={snowAxis.ticks}
              tickFormatter={(v: number) => `${v} ${snowUnit}`}
              tick={{ fill: AXIS_TEXT, fontSize: 11 }}
              tickLine={false}
              axisLine={false}
              width={56}
            />
            <YAxis
              yAxisId={RIGHT}
              orientation="right"
              domain={levelAxis.domain}
              ticks={levelAxis.ticks}
              tickFormatter={(v: number) =>
                units === "us" && v !== 0 ? `${(v / 1000).toLocaleString("en-US")}k ft` : `${v.toLocaleString("en-US")} ${levelUnit}`
              }
              tick={{ fill: AXIS_TEXT, fontSize: 11 }}
              tickLine={false}
              axisLine={false}
              width={56}
            />
            <ReferenceLine yAxisId={RIGHT} y={bandElev} stroke={REFERENCE_COLOR} strokeWidth={1} />
            <Bar yAxisId={LEFT} dataKey="snow" fill={SNOW_COLOR} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            <Line
              yAxisId={RIGHT}
              dataKey="level"
              stroke={LEVEL_COLOR}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              dot={false}
              activeDot={{ r: 4, stroke: "#ffffff", strokeWidth: 2 }}
              connectNulls
              isAnimationActive={false}
            />
            <Tooltip
              cursor={{ fill: "rgba(0,0,0,0.04)" }}
              content={(props: TooltipContentProps) => {
                const point = props.payload?.[0]?.payload as PlotPoint | undefined;
                if (!props.active || !point) return null;
                return (
                  <div className="rounded-md border bg-background px-3 py-2 text-xs shadow-sm">
                    <p className="mb-1 font-medium">{tooltipTime.format(point.t)}</p>
                    <p className="flex items-center gap-2">
                      <span aria-hidden className="inline-block size-2 rounded-sm" style={{ background: SNOW_COLOR }} />
                      Snowfall {formatSnowTenths(point.snowCm, units)}
                    </p>
                    {point.snowLevelM !== null && (
                      <p className="flex items-center gap-2">
                        <span aria-hidden className="inline-block h-0.5 w-2" style={{ background: LEVEL_COLOR }} />
                        Snow level {formatSnowLevel(point.snowLevelM, units)}
                      </p>
                    )}
                  </div>
                );
              }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
