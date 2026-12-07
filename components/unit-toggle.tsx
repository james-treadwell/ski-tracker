"use client";

import { useOptimistic, useTransition } from "react";
import { cn } from "cn";
import { setUnits } from "@/app/actions";
import type { Units } from "@/lib/units";

const LABEL: Record<Units, string> = { us: "°F · in", metric: "°C · cm" };
const NAME: Record<Units, string> = { us: "US units", metric: "Metric units" };

/**
 * Two-way switch between US and metric units. Saving is a Server Action that sets the cookie and
 * returns the page re-rendered; the switch flips immediately. `units` is null while the server is
 * still reading the cookie.
 */
export function UnitToggle({ units }: { units: Units | null }) {
  const [pending, startTransition] = useTransition();
  const [shown, setShown] = useOptimistic(units);

  return (
    <div
      role="group"
      aria-label="Units"
      aria-busy={pending}
      className="inline-flex items-center rounded-lg bg-muted p-0.5 text-sm"
    >
      {(["us", "metric"] as const).map((u) => {
        const active = shown === u;
        return (
          <button
            key={u}
            type="button"
            aria-pressed={active}
            aria-label={NAME[u]}
            disabled={units === null}
            onClick={() => {
              if (active) return;
              startTransition(async () => {
                setShown(u);
                await setUnits(u);
              });
            }}
            className={cn(
              "min-h-8 rounded-md px-2.5 font-medium tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
              active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {LABEL[u]}
          </button>
        );
      })}
    </div>
  );
}
