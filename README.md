# Snowcast

Snow forecasts for Colorado ski resorts, at base, mid-mountain and summit, with an honest range.

Snowcast pulls several weather models every few hours, checks each one against what SNOTEL stations
actually measured, and blends them, giving more weight to the models that have been right lately. The goal
is one number per resort and elevation band for the next 24 h, 48 h, 72 h, 5 days and 10 days, with a low /
likely / high range (P10 / P50 / P90) and a confidence level. The NWS forecast discussion and avalanche danger
appear alongside as context.

**Production:** https://ski-tracker-alpha.vercel.app (Vercel, Hobby plan) · **Database:** Neon Postgres

## Where things stand

_As of 2026-12-07._ The data pipeline is live and running on schedule, and the blend writes `blended_forecast`
every hour. The home page ranks resorts by expected 72 h snow, and each resort has its own forecast page.

| Piece | Status |
|---|---|
| Resorts, elevation bands, NWS grid, nearby SNOTEL stations | ✅ Seeded: 20 Colorado resorts, 60 forecast points; 19 resorts linked to stations |
| Open-Meteo deterministic models (HRRR, NBM, GFS, ECMWF, ICON, GEM) | ✅ Ingested on schedule |
| Open-Meteo ensembles (ECMWF, GEFS, GEM) as 6-hourly SWE P10/P50/P90 | ✅ Ingested on schedule |
| NWS gridpoint snowfall and forecast discussions | ✅ Ingested on schedule |
| SNOTEL daily observations | ✅ Ingested daily (last 3 days, upserted) |
| Avalanche danger (avalanche.org map layer, zone by point-in-polygon) | ✅ Ingested daily; shown on resort pages |
| Daily rollup into `forecast_daily_by_model`, 48 h prune of raw rows | ✅ Runs daily with observations |
| Verification: per-day errors on cold days → `model_skill` (MAE, bias, n) and `resorts.bias_ratio` | ✅ Daily, in the observations job. The blend doesn't read either yet |
| Blend (`blended_forecast`), re-run after each short-range ingest | ✅ Runs hourly; skill-based weights shrunk toward the (placeholder) starting weights; no bias ratio yet |
| Confidence labels (high / medium / low) from range and model agreement | ✅ Thresholds are placeholders |
| Read API (`/api/resorts/…`) | ✅ Cached, refreshed by the jobs |
| Home page: resorts ranked by 72 h snow, range, Powder badge | ✅ |
| Resort pages: totals, hourly chart, bands, model comparison, NWS discussion, SNOTEL | ✅ |
| Methodology page; Open-Meteo CC BY 4.0 credit in the footer of every page | ✅ |
| US units by default with a metric toggle (cookie); phone layout checked at 390 px | ✅ |
| `/admin`: manual resort reports and ingest health, behind Basic auth | ✅ Needs `ADMIN_PASSWORD` in Vercel |
| Failure alerts by email (Resend): failed or crashed job, blend over 3 h old | ✅ Needs `RESEND_API_KEY` and `ALERT_EMAIL_TO` in Vercel |
| Sign-in with Google or an emailed link (Better Auth), account menu in the header | 🚧 Needs migration 0011 and the auth variables below; nothing uses the account yet |

Known gaps:
- **Sunlight** has no SNOTEL station within 30 km, so it can't be verified yet.
- **Steamboat** sits ~2 km outside CAIC's zone polygons; it takes the nearest zone's rating (allowed up to 5 km).
- **GEM** and **ICON EPS** don't publish run times that Open-Meteo exposes, so their `init_time` is empty and
  the rollup falls back to the fetch time.
- **`ensemble_6h`** is never pruned (it grows by about 9,000 rows a day).

## How it works

```
Open-Meteo ─┐
NWS ────────┼─► /api/jobs/* (Vercel Schedules) ─► forecast_hourly, ensemble_6h,
SNOTEL ─────┘                                     observations, nws_discussions
                                                          │
                                       daily rollup ◄─────┘
                                            │
                                            ▼
                                  forecast_daily_by_model ──► verify ──► model_skill
                                                                               │
                                     blend ◄───────────────────────────────────┘
                                       │
                                       ▼
                                blended_forecast ──► home page
```

1. **Ingest.** Scheduled routes fetch each source and store raw output. Every run writes one `ingest_runs` row
   per model with its status, error and Open-Meteo calls used.
2. **Roll up.** Once a day, hourly model output becomes daily snow-phase SWE per point, model, run and day, on
   the same day boundary as SNOTEL. Raw hourly rows are then deleted 48 h after their run was fetched; the
   daily rows are kept long term.
3. **Verify** _(job next)_: score each model's daily forecasts against SNOTEL over a rolling 30 days, by lead time
   (`d1`, `d2-3`, `d4-7`, `d8-10`). `lib/verify/score.ts` produces one error per resort, model, init date and
   day: the model's `swe_mm` at the resort's forecast point closest in elevation to its stations, minus the
   weighted mean SNOTEL precip increment over the stations whose max temperature stayed at or below 2 °C
   (so it fell as snow). Days where both are under 1.27 mm (half a 0.1 in gauge step) are skipped, so dry
   days don't flatter every model. Lead = valid date − init date; the lead bucket uses `lead_days` instead
   (day 1 = first full SNOTEL day after the run), since valid date − init date is 0 for a 00Z run's first day
   and 1 for a 12Z run's. `lib/verify/skill.ts` groups 30 days of errors ending yesterday into `model_skill`
   (one set of rows per `window_end`), and sets `resorts.bias_ratio` = total observed ÷ total blended SWE,
   clamped to 0.7–1.5. Past blends aren't stored, so each one is rebuilt from the models' daily SWE with the
   blend's own weights.
4. **Blend.** At the end of every short-range run: each model's latest run per point, weighted by lead time,
   with snow fraction from the snow level and a Kuchera SLR, for hourly rows (72 h) and 24h/48h/72h/5d/10d
   totals. Weights (`skillWeights` in `lib/blend/weights.ts`): per resort and lead bucket, prior × 1/(MAE + 1)
   normalized, and each model moves n / (n + 15) of the way from its starting weight toward that, so with
   no history the starting weights apply exactly. P10/P90 come from the ensemble's spread. Each period gets a
   confidence label (`lib/blend/aggregate.ts`): (P90 − P10) / P50 and the spread of the models' own totals
   (coefficient of variation), high when both are tight and low when either is wide. The job then calls
   `revalidateTag('forecast', { expire: 0 })` so pages read the new numbers. The same write upserts each point's
   next 6 hours of snow, SWE and 2 m temperature into `blend_archive`, one row per hour, kept long term. A
   row is replaced only by an equal or shorter lead, so each hour keeps the newest run's value (1 h ahead when
   no run is missed): the best estimate of what fell where no SNOTEL station measures it.

## Scheduled jobs

All routes live under `app/api/jobs/<name>/route.ts`, accept `GET`, and return 401 unless the request carries
`Authorization: Bearer $CRON_SECRET`. Schedules are in [`vercel.json`](vercel.json) (Vercel Schedules, beta).
Times are UTC unless noted. On Hobby every run can start up to 15 minutes late.

| Route | Schedule | Does | Open-Meteo calls / run |
|---|---|---|---|
| `/api/jobs/short-range` | `20 * * * *` | HRRR + NBM, next 48 h, all 60 points | 150 |
| `/api/jobs/global` | `0 4,10,16,22 * * *` | GFS, ECMWF IFS, ICON, GEM to 10 days + NBM to 11 days | 384 |
| `/api/jobs/ensemble` | `40 1,7,13,19 * * *` | ECMWF, GEFS, GEM ensembles at each resort's mid point | 206 |
| `/api/jobs/nws` | `50 */3 * * *` | Gridpoint snowfall per resort + latest AFD per office | — |
| `/api/jobs/observations` | `0 9 * * *` America/Denver | SNOTEL (last 3 days) and avalanche danger, then rollup, then verification, then prune | — |

That comes to about 1,230 runs a month (Hobby allows 5,000) and about 5,960 Open-Meteo calls a day (the free
tier allows 10,000 a day and 600 a minute). The Open-Meteo jobs are offset so the 15-minute delay can't stack
two of them into the same minute.

**Open-Meteo budget** (`lib/budget.ts`): every request attempt, retries included, adds its weight to its run's
`calls_used`, using the same formula as the "equivalent to N calls" note on Open-Meteo's docs pages
(`callWeight` in `lib/sources/openMeteo.ts`): max(1, series ÷ 10, days ÷ 14 × series ÷ 10) per location, where
series = variables × models and every ensemble member counts. Each scheduled request is for one model and
lists only the variables that model provides (the `models` lists in `FORECAST_VARS`). The daily job emails when yesterday's UTC total or
today's so far passes 8,000, and while today's total is over 8,000 the short-range job skips its requests on odd
UTC hours (recorded as a `budget-skip` run; the blend still runs). `/admin` shows today's total.

## Read API

Public, read-only JSON. Pages call the same functions in `lib/queries.ts` directly; the routes are for outside
use and for debugging in the browser.

| Route | Returns |
|---|---|
| `GET /api/resorts` | Every resort with each band's blended totals (24h … 10d) |
| `GET /api/resorts/[slug]/forecast` | The blend per band: hourly rows for 72 h, and totals with P10/P50/P90, snow level and confidence |
| `GET /api/resorts/[slug]/models` | Each model's own totals per band (same snow rules, no weighting), the weights in use, `model_skill` scores and the ensemble windows |
| `GET /api/resorts/[slug]/conditions` | Nearby SNOTEL stations with the last 14 days, resort reports and avalanche danger |

Unknown slugs return 404. Snow is in cm, SWE in mm, elevations in m, times in UTC (ISO 8601).

Every query is cached with `'use cache'` and tagged. `short-range` expires `forecast` after each blend and
`observations` expires `conditions` after SNOTEL or avalanche danger, both with `revalidateTag(tag, { expire: 0 })`, so the next
request reads fresh data. `/api/resorts` is prerendered at build time and refreshed the same way.

## Getting started

### Prerequisites

- Node.js 20+ and npm
- Access to the Neon database and the Vercel project

### Environment

Copy the project's environment into `.env.local` (`npx vercel env pull .env.local`, or by hand):

| Variable | Needed for | Notes |
|---|---|---|
| `DATABASE_URL` | everything | Neon connection string |
| `CRON_SECRET` | job routes | Random string of at least 16 characters. Must match the value in Vercel, which sends it with every scheduled run. `vercel env pull` won't keep a local-only value |
| `ADMIN_PASSWORD` | `/admin` | Password for the admin page's Basic auth (any username). Unset = nobody gets in. Set it in Vercel for Production and Preview |
| `RESEND_API_KEY` | alerts | Resend API key (free tier). Unset = alerts only go to the function logs |
| `ALERT_EMAIL_TO` | alerts | Where alerts go. With the default sender this must be the email on your Resend account |
| `ALERT_EMAIL_FROM` | alerts | Optional. Defaults to `Snowcast alerts <onboarding@resend.dev>`; set it once you've verified a domain in Resend |
| `BETTER_AUTH_SECRET` | sign-in | Random string of at least 32 characters (`openssl rand -base64 32`). Required in production; without it `/api/auth` fails. Changing it signs everyone out |
| `BETTER_AUTH_URL` | sign-in | The site's origin, e.g. `https://ski-tracker-alpha.vercel.app`. Set it for Production only: unset, it comes from the request, which is what preview deployments need |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | sign-in | Optional. Google OAuth web client; the Google button appears only when both are set. Authorized redirect URI: `https://ski-tracker-alpha.vercel.app/api/auth/callback/google` (add `http://localhost:3000/api/auth/callback/google` for local use) |
| `AUTH_EMAIL_FROM` | sign-in | Optional sender for sign-in emails. Falls back to `ALERT_EMAIL_FROM`, then `Snowcast <onboarding@resend.dev>`. Sign-in emails need `RESEND_API_KEY`: without it they're printed to the server console locally and fail in production. The default sender only delivers to your own Resend address, so verify a domain before real users sign in |
| `NWS_USER_AGENT` | NWS, AWDB | Recommended: identify yourself with contact details, e.g. `snowcast (you@example.com)`. Falls back to a generic value |

> ⚠️ **One database for every environment.** Local development, preview deployments and production all use the
> same `DATABASE_URL`. Anything you run locally (seed, jobs, migrations) changes production data.

### Install, migrate, seed, run

```bash
npm install
npx drizzle-kit migrate   # apply migrations in drizzle/
npm run seed              # resorts, forecast points, NWS grid, SNOTEL stations (safe to re-run)
npm run dev               # http://localhost:3000
```

Run a job locally:

```bash
source <(grep '^CRON_SECRET=' .env.local)
curl -H "Authorization: Bearer $CRON_SECRET" localhost:3000/api/jobs/short-range
```

The response lists each run with its status, rows written, calls used and duration.

### Scripts

| Command | Does |
|---|---|
| `npm run dev` | Next.js dev server |
| `npm run build` / `npm start` | Production build / serve |
| `npm test` | Vitest unit tests (sources, job plumbing, rollup) |
| `npm run lint` | ESLint |
| `npm run seed` | `scripts/seed-resorts.ts` with `.env.local` loaded |
| `npm run enrich:resorts` | NWS grid and SNOTEL stations (within 50 km) for imported resorts; `-- --dry-run` writes nothing |
| `npm run archive:check` | Read-only: gaps in `blend_archive` over the last 48 h, the raw prune's backlog, the table's size; `-- --hours 24 --resorts a,b` |
| `npm run observed:snow` | Read-only: every resort's observed new snow over 24 h, 72 h and 7 d with its source (report, SNOTEL, forecast archive), and counts by source and state |
| `npx drizzle-kit generate` | Create a migration after editing `lib/db/schema.ts` |
| `npx drizzle-kit migrate` | Apply pending migrations |

## Project layout

```
app/api/jobs/<name>/route.ts  Scheduled job routes (thin wrappers)
app/api/resorts/              Read API routes (thin wrappers over lib/queries.ts)
lib/db/schema.ts              All tables (Drizzle)
lib/db/client.ts              Drizzle over Neon HTTP
lib/geo/                      Distance, NWS /points and SNOTEL station lookups shared by the scripts
lib/sources/                  API clients: openMeteo.ts, nws.ts, snotel.ts, avalanche.ts (Zod-validated)
lib/jobs/run.ts               Auth, ingest_runs tracking, job response
lib/jobs/ingest.ts            Job bodies
lib/jobs/rollup.ts            Daily rollup and 48 h prune (SQL)
lib/jobs/blend.ts             Blend loader, blended_forecast and blend_archive writer
lib/verify/score.ts           Forecast errors against cold-day SNOTEL precip (pure parts unit-tested)
lib/verify/skill.ts           model_skill and resorts.bias_ratio from 30 days of errors
lib/blend/                    Blend math (pure, unit-tested)
lib/observed/                 Observed new snow: estimate.ts picks report, SNOTEL hourly depth or blend_archive (pure); load.ts reads its inputs
lib/queries.ts                Cached read queries for pages and the read API
lib/units.ts                  Unit conversions and the units cookie (data stays metric)
lib/units-server.ts           getUnits(): reads the cookie (call inside <Suspense>)
lib/format.ts                 Display text in the reader's units ("likely 8 in (5–12)")
app/actions.ts                setUnits Server Action behind the toggle
components/ui/                shadcn/ui components (base-nova)
components/hourly-snow-chart.tsx  Recharts snowfall + snow level chart (client component)
app/resorts/[slug]/           Resort page (prerendered for every resort)
app/methodology/              How the forecast works (static)
app/admin/                    Report entry (Server Action) and ingest health; not linked from the site
proxy.ts                      Basic auth for /admin (lib/admin/auth.ts; the page and action check again)
lib/admin/                    Auth, report form parsing, ingest health queries
lib/alerts.ts                 Failure and stale-blend emails (Resend), with reminders and resolutions
lib/auth.ts                   Better Auth: Google, magic links, sessions in user/session/account/verification
lib/auth-email.ts             The magic-link email (Resend, console fallback locally)
lib/session.ts                getSignedInUser(): no session cookie means no Better Auth and no query
app/api/auth/[...all]/        Better Auth's routes (sign-in, callbacks, sign-out)
app/sign-in/                  Sign-in page; components/account-menu.tsx is the header control
components/attribution.tsx    Open-Meteo credit, shared by the footer and methodology
scripts/seed-resorts.ts       One-off/idempotent seed
scripts/check-blend-archive.ts  Archive gaps, prune backlog and size (npm run archive:check)
data/resorts.json             Resort list (name, coordinates, base/mid/summit elevations)
drizzle/                      Migrations
vercel.json                   Framework pin and schedules
```

## Data sources

| Source | Used for | Notes |
|---|---|---|
| [Open-Meteo Forecast API](https://open-meteo.com/en/docs) | Deterministic models | Ids: `ncep_hrrr_conus`, `ncep_nbm_conus`, `gfs_global`, `ecmwf_ifs`, `icon_seamless`, `gem_seamless`. Stored under short keys (`hrrr`, `nbm`, `gfs`, `ecmwf`, `icon`, `gem`) |
| [Open-Meteo Ensemble API](https://open-meteo.com/en/docs/ensemble-api) | Ensembles | `ecmwf_ifs025` (51 members), `ncep_gefs_seamless` (31), `gem_global` (21). Each member counts as a variable against the call budget (the docs page's calculator doesn't know `gem_global` and shows 1; we count 21) |
| [api.weather.gov](https://www.weather.gov/documentation/services-web-api) | Gridpoint snowfall, forecast discussions | Needs a User-Agent |
| [NRCS AWDB REST API](https://wcc.sc.egov.usda.gov/awdbRestApi/swagger-ui/index.html) | SNOTEL stations and daily data | Inches and °F, converted to mm, cm and °C |
| [avalanche.org map layer](https://api.avalanche.org/v2/public/products/map-layer) | Avalanche danger | GeoJSON, one feature per rated area with the day's highest level. CAIC regroups its ~100 small zones into a handful of areas each day, so a resort's zone (`resorts.avy_zone`) is re-matched every run |

## Conventions worth knowing

- **Day boundary = SNOTEL's.** Every Colorado SNOTEL station reports on UTC−8 all year. The daily value for
  date D is the reading at the midnight that ends D, so day D runs from **D 08:00 UTC to D+1 08:00 UTC**.
  Forecast days in `forecast_daily_by_model` use the same window, so `valid_date` joins straight to
  `observations.date`.
- **Daily SNOTEL precip** is the change in the season-to-date total. That total resets to 0 on Oct 1, and drops of
  up to 0.2 in are treated as gauge noise.
- **Elevation.** Open-Meteo adjusts temperature for each point's elevation but not precipitation, so base,
  mid and summit get the same precipitation. They differ through the rain/snow split: each hour's precipitation
  counts as snow by the band's 2 m temperature (all snow at ≤ 0 °C, all rain at ≥ 2 °C, linear between).
- **Hour stamps.** Open-Meteo stamps precipitation at the end of the hour; NWS gridpoint hours at the start.
- **`lead_days`** 1 is the first full day after the model run started; `init_date` is the run's UTC date.
- **Units.** SWE and precipitation in mm, snow depth and snowfall in cm, temperatures in °C, elevations in m.

## Operations

**Alerts:** at the end of every job (`lib/alerts.ts`, called from `handleJob`), an email goes out if a run in
that job failed or the job crashed, or if the newest `blended_forecast.computed_at` is over 3 hours old. Each
problem emails once, then every 6 hours while it lasts, then once when it clears; `alert_state` remembers
what's open, and everything from one job run goes in one email. A failed send is retried by the next run.
Alerting never fails a job, and the job's JSON response lists what it sent (`alertsSent`).

**Admin page:** `/admin` asks for a password (the browser's sign-in box; any username, `ADMIN_PASSWORD` as the
password). It shows each source's last success against its schedule (stale = overdue by more than one run), the
last 50 ingest runs with full errors, and a form for resort snow reports. Amounts are typed in the units chosen
in the header and stored in cm; the time is resort time.

**Sign-in:** Better Auth (`lib/auth.ts`) with Google and emailed magic links. A link works once, expires after
15 minutes, and is stored hashed. Sessions last 7 days; a signed cookie caches each one for 5 minutes, so most
signed-in page views skip the database. A Google sign-in joins an existing account with the same email only
when Google says the address is verified. Signed-out visitors cost nothing extra: without a session cookie the
header renders the same "Sign in" link that's in the prerendered page and loads neither Better Auth nor the
database. `/admin` keeps its own Basic auth and ignores sign-in.

**Is ingest healthy?** Check `ingest_runs`:

```sql
SELECT source, model, status, calls_used, started_at, error
FROM ingest_runs
ORDER BY id DESC
LIMIT 30;
```

Runs still `running` after 10 minutes are marked `error` ("presumed killed") by the next job. Vercel doesn't
retry failed runs; the next scheduled run picks up the latest data.

**Run a job by hand:** Vercel dashboard → project → Observability → Schedules → pick the schedule →
**Run Schedule**, or `curl` the production URL with the secret.

**Deploying:** merge to `main`. Vercel builds and deploys production, and the schedules in `vercel.json` go
live with it. Migrations aren't applied by the build: run `npx drizzle-kit migrate` yourself, and remember it
hits the shared database.

**`vercel.json` pins `"framework": "nextjs"`.** The Vercel project was created before the app existed and
detected no framework; without the pin, production serves only `public/` and every route returns 404.

## Next steps

1. Apply `resorts.bias_ratio` in the blend, once there are enough cold snowy days per resort to trust it.
2. Replace the placeholder starting weights and confidence thresholds; per-period ensemble totals for tighter
   P10/P90 (today every 5d/10d total is labelled low because of it).
3. Show resort snow reports on resort pages.
4. Prune `ensemble_6h`.

## Contributing

This project uses a Next.js release with breaking changes from older versions, including Cache Components.
Read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code; see
[`AGENTS.md`](AGENTS.md).
