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

export interface HourlyPoint {
  /** Start of the hour, unix ms. */
  t: number;
  /** Blended P50 snowfall in the hour, inches. */
  snowIn: number;
  /** Snow level, feet (null when no model gave one). */
  snowLevelFt: number | null;
}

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

const fmtFt = (ft: number) => `${Math.round(ft).toLocaleString("en-US")} ft`;
const fmtIn = (inches: number) =>
  inches === 0 ? "0 in" : inches < 0.05 ? "< 0.1 in" : `${inches.toFixed(1)} in`;

export function HourlySnowChart({
  hours,
  bandLabel,
  bandElevFt,
  timeZone,
}: {
  hours: HourlyPoint[];
  bandLabel: string;
  bandElevFt: number;
  timeZone: string;
}) {
  const hourOf = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" });
  const dayTick = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric" });
  const tooltipTime = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });

  // Ticks at local midnight and noon.
  const ticks = hours.map((h) => h.t).filter((t) => Number(hourOf.format(t)) % 12 === 0);

  const snowAxis = niceAxis(0, Math.max(0.2, ...hours.map((h) => h.snowIn)), [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2]);
  const levels = hours.flatMap((h) => (h.snowLevelFt === null ? [] : [h.snowLevelFt]));
  // Snow levels far below the terrain (very cold air) are real but read as "snow everywhere"; the axis
  // never goes below sea level.
  const levelAxis = niceAxis(
    Math.max(0, Math.min(bandElevFt, ...levels) - 500),
    Math.max(bandElevFt, ...levels) + 500,
    [1000, 2000, 2500, 5000],
  );

  return (
    <figure className="flex flex-col gap-3">
      <figcaption className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted-foreground">
        <span className="flex items-center gap-2">
          <span aria-hidden className="inline-block size-3 rounded-sm" style={{ background: SNOW_COLOR }} />
          Snowfall per hour (in, left axis)
        </span>
        <span className="flex items-center gap-2">
          <span aria-hidden className="inline-block h-0.5 w-4 rounded-full" style={{ background: LEVEL_COLOR }} />
          Snow level (ft, right axis)
        </span>
        <span className="flex items-center gap-2">
          <span aria-hidden className="inline-block h-px w-4" style={{ background: REFERENCE_COLOR }} />
          {bandLabel} elevation, {fmtFt(bandElevFt)}
        </span>
      </figcaption>

      <div className="h-72 w-full">
        {/* Renders in the browser only: it measures its box first, and Recharts' random ids can't be prerendered. */}
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={hours} margin={{ top: 8, right: 4, bottom: 0, left: 4 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke={GRID_COLOR} />
            <XAxis
              dataKey="t"
              ticks={ticks}
              tickFormatter={(t: number) => dayTick.format(t)}
              tick={{ fill: AXIS_TEXT, fontSize: 12 }}
              tickLine={false}
              axisLine={{ stroke: GRID_COLOR }}
              interval={0}
            />
            <YAxis
              yAxisId={LEFT}
              domain={snowAxis.domain}
              ticks={snowAxis.ticks}
              tickFormatter={(v: number) => `${v} in`}
              tick={{ fill: AXIS_TEXT, fontSize: 12 }}
              tickLine={false}
              axisLine={false}
              width={60}
            />
            <YAxis
              yAxisId={RIGHT}
              orientation="right"
              domain={levelAxis.domain}
              ticks={levelAxis.ticks}
              tickFormatter={(v: number) => (v === 0 ? "0 ft" : `${(v / 1000).toLocaleString("en-US")}k ft`)}
              tick={{ fill: AXIS_TEXT, fontSize: 12 }}
              tickLine={false}
              axisLine={false}
              width={64}
            />
            <ReferenceLine yAxisId={RIGHT} y={bandElevFt} stroke={REFERENCE_COLOR} strokeWidth={1} />
            <Bar yAxisId={LEFT} dataKey="snowIn" fill={SNOW_COLOR} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            <Line
              yAxisId={RIGHT}
              dataKey="snowLevelFt"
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
                const point = props.payload?.[0]?.payload as HourlyPoint | undefined;
                if (!props.active || !point) return null;
                return (
                  <div className="rounded-md border bg-background px-3 py-2 text-xs shadow-sm">
                    <p className="mb-1 font-medium">{tooltipTime.format(point.t)}</p>
                    <p className="flex items-center gap-2">
                      <span aria-hidden className="inline-block size-2 rounded-sm" style={{ background: SNOW_COLOR }} />
                      Snowfall {fmtIn(point.snowIn)}
                    </p>
                    {point.snowLevelFt !== null && (
                      <p className="flex items-center gap-2">
                        <span aria-hidden className="inline-block h-0.5 w-2" style={{ background: LEVEL_COLOR }} />
                        Snow level {fmtFt(point.snowLevelFt)}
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
