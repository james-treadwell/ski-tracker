import { eq, relations } from 'drizzle-orm';
import type { TierPlan } from '../promotion';
import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  serial,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const elevationBand = pgEnum('elevation_band', ['base', 'mid', 'summit']);

export const blendPeriod = pgEnum('blend_period', ['24h', '48h', '72h', '5d', '10d', 'hourly']);

export const leadBucket = pgEnum('lead_bucket', ['d1', 'd2-3', 'd4-7', 'd8-10']);

export const confidenceLevel = pgEnum('confidence_level', ['high', 'medium', 'low']);

/** tracked: seeded, with forecast points and every job. on_demand: imported catalog entry, no jobs. */
export const resortTier = pgEnum('resort_tier', ['tracked', 'on_demand']);

/**
 * Whether a resort's SNOTEL stations have been looked up. linked: 1–3 rows in resort_stations.
 * none_within_50km: its state has SNOTEL stations, none close enough. not_covered: its state has none.
 */
export const snotelStatus = pgEnum('snotel_status', ['linked', 'none_within_50km', 'not_covered']);

const tstz = (name: string) => timestamp(name, { withTimezone: true });

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

/**
 * Tracked resorts are seeded by hand (NWS grid looked up once via /points/{lat},{lon}); on-demand
 * resorts are imported from OpenSkiMap (scripts/import-ski-areas.ts).
 */
export const resorts = pgTable(
  'resorts',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    lat: doublePrecision('lat').notNull(),
    lon: doublePrecision('lon').notNull(),
    baseElevM: integer('base_elev_m').notNull(),
    summitElevM: integer('summit_elev_m').notNull(),
    timezone: text('timezone').notNull(),
    region: text('region').notNull(),
    nwsOffice: text('nws_office'),
    nwsGridX: integer('nws_grid_x'),
    nwsGridY: integer('nws_grid_y'),
    /** Null until the station lookup has run (seed or scripts/enrich-resorts.ts), or after the resort moved. */
    snotelStatus: snotelStatus('snotel_status'),
    /** Set by the daily observations job: the avalanche.org center and map-layer zone covering the resort. */
    avyCenterId: text('avy_center_id'),
    /**
     * The map-layer feature id. CAIC regroups its small zones into rated areas every day, and each
     * area is identified by one member zone's id, so this can change from day to day.
     */
    avyZone: text('avy_zone'),
    /**
     * b_resort: observed ÷ blended SWE on scored days over the last 30, clamped to 0.7–1.5. Written daily
     * by verification; null until there's data (the blend treats null as 1).
     */
    biasRatio: real('bias_ratio'),
    tier: resortTier('tier').notNull().default('on_demand'),
    /** Two-letter US state code, e.g. "CO". */
    state: text('state').notNull(),
    /** Catalog the row came from ("openskimap") and its id there; null for a row with no catalog link. */
    source: text('source'),
    sourceId: text('source_id'),
    /** The catalog's nearby towns, comma-separated (e.g. "Teton Village"), for search; '' if it lists none. */
    aliases: text('aliases').notNull().default(''),
    /** On-demand resorts: when a page view last claimed a forecast refresh (lib/on-demand.ts). */
    refreshClaimedAt: tstz('refresh_claimed_at'),
  },
  (t) => [
    uniqueIndex('resorts_source_uq').on(t.source, t.sourceId),
    index('resorts_name_trgm_idx').using('gin', t.name.op('gin_trgm_ops')),
    index('resorts_aliases_trgm_idx').using('gin', t.aliases.op('gin_trgm_ops')),
  ],
);

/** The resorts the jobs forecast and the site lists. */
export const isTracked = eq(resorts.tier, 'tracked');

/** 3 per resort; elevation is passed to Open-Meteo for downscaling. */
export const forecastPoints = pgTable(
  'forecast_points',
  {
    id: serial('id').primaryKey(),
    resortId: integer('resort_id')
      .notNull()
      .references(() => resorts.id, { onDelete: 'cascade' }),
    band: elevationBand('band').notNull(),
    lat: doublePrecision('lat').notNull(),
    lon: doublePrecision('lon').notNull(),
    elevM: integer('elev_m').notNull(),
  },
  (t) => [uniqueIndex('forecast_points_resort_band_uq').on(t.resortId, t.band)],
);

/** Loaded from the AWDB stations endpoint. */
export const snotelStations = pgTable('snotel_stations', {
  triplet: text('triplet').primaryKey(), // e.g. 428:CA:SNTL
  name: text('name').notNull(),
  lat: doublePrecision('lat').notNull(),
  lon: doublePrecision('lon').notNull(),
  elevM: integer('elev_m').notNull(),
});

/** 1–3 nearby stations per resort. */
export const resortStations = pgTable(
  'resort_stations',
  {
    resortId: integer('resort_id')
      .notNull()
      .references(() => resorts.id, { onDelete: 'cascade' }),
    triplet: text('triplet')
      .notNull()
      .references(() => snotelStations.triplet, { onDelete: 'cascade' }),
    distanceKm: real('distance_km').notNull(),
    elevDiffM: integer('elev_diff_m').notNull(),
    weight: real('weight').notNull(),
  },
  (t) => [primaryKey({ columns: [t.resortId, t.triplet] })],
);

// ---------------------------------------------------------------------------
// Ingest + raw model output
// ---------------------------------------------------------------------------

/** Health check and Open-Meteo call budget. */
export const ingestRuns = pgTable(
  'ingest_runs',
  {
    id: serial('id').primaryKey(),
    source: text('source').notNull(),
    model: text('model'),
    initTime: tstz('init_time'),
    startedAt: tstz('started_at').notNull().defaultNow(),
    finishedAt: tstz('finished_at'),
    status: text('status').notNull().default('running'),
    error: text('error'),
    callsUsed: integer('calls_used').notNull().default(0),
    /** On-demand refresh runs only: the resort they fetched. Scheduled runs cover every tracked resort. */
    resortId: integer('resort_id').references(() => resorts.id, { onDelete: 'set null' }),
  },
  (t) => [
    index('ingest_runs_source_started_idx').on(t.source, t.startedAt),
    index('ingest_runs_resort_idx').on(t.resortId),
  ],
);

/**
 * Resort page views per UTC day, any tier: each page view POSTs /api/resorts/[slug]/refresh once.
 * The nightly promotions job (lib/promotion.ts) ranks on-demand resorts by these.
 */
export const resortViews = pgTable(
  'resort_views',
  {
    resortId: integer('resort_id')
      .notNull()
      .references(() => resorts.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    views: integer('views').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.resortId, t.day] })],
);

/** Each nightly run of the promotions job (lib/promotion.ts): its plan, and whether it was applied. */
export const promotionPlans = pgTable('promotion_plans', {
  id: serial('id').primaryKey(),
  createdAt: tstz('created_at').defaultNow(),
  applied: boolean('applied').notNull(),
  plan: jsonb('plan').$type<TierPlan>().notNull(),
});

/** Calls reserved from the on-demand share of the Open-Meteo budget, per UTC day (lib/budget.ts). */
export const openMeteoOnDemand = pgTable('open_meteo_on_demand', {
  day: date('day').primaryKey(),
  calls: numeric('calls', { precision: 10, scale: 2, mode: 'number' }).notNull().default(0),
});

/** Raw model output; rows older than 48h deleted. */
export const forecastHourly = pgTable(
  'forecast_hourly',
  {
    runId: integer('run_id')
      .notNull()
      .references(() => ingestRuns.id, { onDelete: 'cascade' }),
    pointId: integer('point_id')
      .notNull()
      .references(() => forecastPoints.id, { onDelete: 'cascade' }),
    validTime: tstz('valid_time').notNull(),
    qpfMm: real('qpf_mm'),
    snowfallCmRaw: real('snowfall_cm_raw'),
    tempC: real('temp_c'),
    t850C: real('t850_c'),
    t700C: real('t700_c'),
    freezingLevelM: real('freezing_level_m'),
    snowLevelM: real('snow_level_m'),
    rhPct: real('rh_pct'),
    cloudPct: real('cloud_pct'),
    weatherCode: smallint('weather_code'), // WMO code
    windKph: real('wind_kph'), // 10 m, like gust and direction
    gustKph: real('gust_kph'),
    windDirDeg: real('wind_dir_deg'),
    wind850Kph: real('wind_850_kph'),
    wind850DirDeg: real('wind_850_dir_deg'),
    wind700Kph: real('wind_700_kph'),
    wind700DirDeg: real('wind_700_dir_deg'),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.pointId, t.validTime] }),
    index('forecast_hourly_valid_time_idx').on(t.validTime),
  ],
);

/** Percentiles only, never individual members. */
export const ensemble6h = pgTable(
  'ensemble_6h',
  {
    runId: integer('run_id')
      .notNull()
      .references(() => ingestRuns.id, { onDelete: 'cascade' }),
    pointId: integer('point_id')
      .notNull()
      .references(() => forecastPoints.id, { onDelete: 'cascade' }),
    validStart: tstz('valid_start').notNull(),
    model: text('model').notNull(),
    sweP10: real('swe_p10'),
    sweP50: real('swe_p50'),
    sweP90: real('swe_p90'),
    members: integer('members').notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.pointId, t.model, t.validStart] })],
);

/** Kept long term; this is what verification scores. */
export const forecastDailyByModel = pgTable(
  'forecast_daily_by_model',
  {
    pointId: integer('point_id')
      .notNull()
      .references(() => forecastPoints.id, { onDelete: 'cascade' }),
    model: text('model').notNull(),
    initDate: date('init_date').notNull(),
    validDate: date('valid_date').notNull(),
    leadDays: integer('lead_days').notNull(),
    sweMm: real('swe_mm'),
    snowCm: real('snow_cm'),
  },
  (t) => [
    primaryKey({ columns: [t.pointId, t.model, t.initDate, t.validDate] }),
    index('forecast_daily_by_model_valid_idx').on(t.validDate),
  ],
);

// ---------------------------------------------------------------------------
// Product
// ---------------------------------------------------------------------------

/** The only forecast table the UI reads. */
export const blendedForecast = pgTable(
  'blended_forecast',
  {
    pointId: integer('point_id')
      .notNull()
      .references(() => forecastPoints.id, { onDelete: 'cascade' }),
    period: blendPeriod('period').notNull(),
    validStart: tstz('valid_start').notNull(),
    validEnd: tstz('valid_end').notNull(),
    snowP10Cm: real('snow_p10_cm'),
    snowP50Cm: real('snow_p50_cm'),
    snowP90Cm: real('snow_p90_cm'),
    sweP50Mm: real('swe_p50_mm'),
    snowLevelM: real('snow_level_m'),
    confidence: real('confidence'), // 0–1, legacy: range only
    /** From the relative range and model agreement; periods only. */
    confidenceLevel: confidenceLevel('confidence_level'),
    /** Blended weather, hourly rows only (null on periods). */
    tempC: real('temp_c'),
    windKph: real('wind_kph'),
    gustKph: real('gust_kph'),
    windDirDeg: real('wind_dir_deg'),
    rhPct: real('rh_pct'),
    cloudPct: real('cloud_pct'),
    weatherCode: smallint('weather_code'),
    computedAt: tstz('computed_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.pointId, t.period, t.validStart] })],
);

/** Each point's blend 1–6 h ahead, one row per hour: the best estimate of what fell where no station measures it. */
export const blendArchive = pgTable(
  'blend_archive',
  {
    pointId: integer('point_id')
      .notNull()
      .references(() => forecastPoints.id, { onDelete: 'cascade' }),
    /** End of the hour, like forecast_hourly.valid_time and observations_hourly.observed_at. */
    validTime: tstz('valid_time').notNull(),
    snowCm: real('snow_cm').notNull(), // blended P50 snow, as blended_forecast.snow_p50_cm
    sweMm: real('swe_mm').notNull(), // blended snow-phase SWE, as swe_p50_mm
    tempC: real('temp_c'), // blended 2 m temperature; null when no weighted model has one
    /** Hours from the blend's start (top of the hour it ran in) to valid_time, 1–6. */
    leadH: smallint('lead_h').notNull(),
  },
  (t) => [primaryKey({ columns: [t.pointId, t.validTime] })],
);

// ---------------------------------------------------------------------------
// Observations + verification
// ---------------------------------------------------------------------------

/** Daily SNOTEL values. */
export const observations = pgTable(
  'observations',
  {
    triplet: text('triplet')
      .notNull()
      .references(() => snotelStations.triplet, { onDelete: 'cascade' }),
    date: date('date').notNull(),
    sweMm: real('swe_mm'),
    depthCm: real('depth_cm'),
    precipMm: real('precip_mm'),
    tminC: real('tmin_c'),
    tmaxC: real('tmax_c'),
  },
  (t) => [primaryKey({ columns: [t.triplet, t.date] })],
);

/** Hourly SNOTEL values, upserted for the last 48 h each hour. */
export const observationsHourly = pgTable(
  'observations_hourly',
  {
    triplet: text('triplet')
      .notNull()
      .references(() => snotelStations.triplet, { onDelete: 'cascade' }),
    observedAt: tstz('observed_at').notNull(),
    sweMm: real('swe_mm'),
    depthCm: real('depth_cm'),
    tempC: real('temp_c'),
  },
  (t) => [primaryKey({ columns: [t.triplet, t.observedAt] })],
);

/** Manual or partner feed. */
export const resortReports = pgTable(
  'resort_reports',
  {
    id: serial('id').primaryKey(),
    resortId: integer('resort_id')
      .notNull()
      .references(() => resorts.id, { onDelete: 'cascade' }),
    reportedAt: tstz('reported_at').notNull(),
    new24hCm: real('new_24h_cm'),
    new48hCm: real('new_48h_cm'),
    baseDepthCm: real('base_depth_cm'),
    source: text('source').notNull(),
  },
  (t) => [index('resort_reports_resort_reported_idx').on(t.resortId, t.reportedAt)],
);

/**
 * Open alert conditions (lib/alerts.ts), so a problem emails once, reminds every few hours and sends
 * one "resolved" email, instead of emailing on every job run. A row is deleted when its problem clears.
 */
export const alertState = pgTable('alert_state', {
  key: text('key').primaryKey(), // e.g. "job:short-range", "blend-stale"
  openedAt: tstz('opened_at').notNull(),
  lastSentAt: tstz('last_sent_at').notNull(),
  summary: text('summary').notNull(),
});

/** Rolling 30-day scores that set blend weights. */
export const modelSkill = pgTable(
  'model_skill',
  {
    resortId: integer('resort_id')
      .notNull()
      .references(() => resorts.id, { onDelete: 'cascade' }),
    model: text('model').notNull(),
    leadBucket: leadBucket('lead_bucket').notNull(),
    maeMm: real('mae_mm').notNull(),
    biasMm: real('bias_mm').notNull(),
    n: integer('n').notNull(),
    windowEnd: date('window_end').notNull(),
  },
  (t) => [primaryKey({ columns: [t.resortId, t.model, t.leadBucket, t.windowEnd] })],
);

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

/** Latest 5 per office. */
export const nwsDiscussions = pgTable(
  'nws_discussions',
  {
    productId: text('product_id').primaryKey(),
    office: text('office').notNull(),
    issuedAt: tstz('issued_at').notNull(),
    text: text('text').notNull(),
  },
  (t) => [index('nws_discussions_office_issued_idx').on(t.office, t.issuedAt)],
);

/** Highest danger rating of the day per map-layer zone (see resorts.avyZone). */
export const avalancheDanger = pgTable(
  'avalanche_danger',
  {
    avyCenterId: text('avy_center_id').notNull(),
    zone: text('zone').notNull(),
    date: date('date').notNull(),
    level: integer('level').notNull(), // 1–5 North American scale
  },
  (t) => [primaryKey({ columns: [t.avyCenterId, t.zone, t.date] })],
);

// ---------------------------------------------------------------------------
// Accounts (Better Auth, lib/auth.ts)
// ---------------------------------------------------------------------------

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  image: text('image'),
  createdAt: tstz('created_at').defaultNow().notNull(),
  updatedAt: tstz('updated_at')
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: tstz('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: tstz('created_at').defaultNow().notNull(),
    updatedAt: tstz('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [index('session_userId_idx').on(t.userId)],
);

/** One row per sign-in method: Google (provider_id 'google'). Magic links need no account row. */
export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: tstz('access_token_expires_at'),
    refreshTokenExpiresAt: tstz('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: tstz('created_at').defaultNow().notNull(),
    updatedAt: tstz('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [index('account_userId_idx').on(t.userId)],
);

/** Pending magic links (value holds the hashed token) and OAuth state. */
export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    createdAt: tstz('created_at').defaultNow().notNull(),
    updatedAt: tstz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
);

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, { fields: [session.userId], references: [user.id] }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, { fields: [account.userId], references: [user.id] }),
}));
