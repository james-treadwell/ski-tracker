'use client';

import { useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { RefreshResponse } from '@/lib/forecast-refresh';

/**
 * Where this page view's refresh request stands.
 * - checking: the request (or a retry after "pending") is in flight; for an on-demand resort with no
 *   forecast, it's being fetched.
 * - current: nothing to show; the page has, or is reloading with, the latest forecast.
 * - deferred: today's on-demand refreshes are used up; the stored forecast (if any) stays until later.
 * - stuck: another refresh was still in flight after every retry.
 * - failed: the request failed.
 */
type Phase = 'checking' | 'current' | 'deferred' | 'stuck' | 'failed';

const PhaseContext = createContext<Phase>('checking');

/** Retries after "pending" (another view's refresh of this resort is in flight). */
const RETRY_MS = 15_000;
const MAX_RETRIES = 2;

async function requestRefresh(slug: string, retry: boolean): Promise<RefreshResponse | null> {
  try {
    const res = await fetch(`/api/resorts/${slug}/refresh${retry ? '?retry=1' : ''}`, { method: 'POST' });
    return res.ok ? ((await res.json()) as RefreshResponse) : null;
  } catch {
    return null;
  }
}

/**
 * Mounted once per resort page view: POSTs /api/resorts/[slug]/refresh (which also counts the view)
 * and reloads the page when that fetched a newer forecast. Children read the outcome through
 * RefreshNote and ForecastPlaceholder.
 */
export function ForecastRefresh({ slug, children }: { slug: string; children: React.ReactNode }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>('checking');
  // StrictMode runs effects twice in development; one page view is one request.
  const started = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    if (!started.current) {
      started.current = true;
      void (async () => {
        for (let attempt = 0; ; attempt++) {
          const res = await requestRefresh(slug, attempt > 0);
          if (!mounted.current) return;
          if (!res) return setPhase('failed');
          if (res.status === 'deferred') return setPhase('deferred');
          if (res.status !== 'pending') {
            setPhase('current');
            // A first "fresh" means this page already has the latest forecast.
            if (res.status === 'refreshed' || attempt > 0) router.refresh();
            return;
          }
          if (attempt === MAX_RETRIES) return setPhase('stuck');
          await new Promise((r) => setTimeout(r, RETRY_MS));
          if (!mounted.current) return;
        }
      })();
    }
    return () => {
      mounted.current = false;
    };
  }, [slug, router]);

  return <PhaseContext value={phase}>{children}</PhaseContext>;
}

/** Next to "Updated …": says so when the stored forecast is all there is until later. */
export function RefreshNote() {
  if (useContext(PhaseContext) !== 'deferred') return null;
  return <> · Showing the last saved forecast. It will update later, since today’s on-demand updates are used up.</>;
}

const PLACEHOLDER: Record<Phase, string> = {
  checking: 'Loading the forecast for this resort…',
  current: 'Loading the forecast for this resort…',
  deferred: 'The forecast will load later. Today’s on-demand updates are used up.',
  stuck: 'The forecast is still loading. Check back in a few minutes.',
  failed: 'The forecast could not be loaded. Try again in a few minutes.',
};

/** In place of the forecast, for an on-demand resort that has none stored yet. */
export function ForecastPlaceholder() {
  return <p className="text-muted-foreground">{PLACEHOLDER[useContext(PhaseContext)]}</p>;
}
