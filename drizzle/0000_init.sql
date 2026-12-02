CREATE TYPE "public"."blend_period" AS ENUM('24h', '48h', '72h', '5d', '10d', 'hourly');--> statement-breakpoint
CREATE TYPE "public"."elevation_band" AS ENUM('base', 'mid', 'summit');--> statement-breakpoint
CREATE TYPE "public"."lead_bucket" AS ENUM('d1', 'd2-3', 'd4-7', 'd8-10');--> statement-breakpoint
CREATE TABLE "avalanche_danger" (
	"avy_center_id" text NOT NULL,
	"zone" text NOT NULL,
	"date" date NOT NULL,
	"level" integer NOT NULL,
	CONSTRAINT "avalanche_danger_avy_center_id_zone_date_pk" PRIMARY KEY("avy_center_id","zone","date")
);
--> statement-breakpoint
CREATE TABLE "blended_forecast" (
	"point_id" integer NOT NULL,
	"period" "blend_period" NOT NULL,
	"valid_start" timestamp with time zone NOT NULL,
	"valid_end" timestamp with time zone NOT NULL,
	"snow_p10_cm" real,
	"snow_p50_cm" real,
	"snow_p90_cm" real,
	"swe_p50_mm" real,
	"snow_level_m" real,
	"confidence" real,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blended_forecast_point_id_period_valid_start_pk" PRIMARY KEY("point_id","period","valid_start")
);
--> statement-breakpoint
CREATE TABLE "ensemble_6h" (
	"run_id" integer NOT NULL,
	"point_id" integer NOT NULL,
	"valid_start" timestamp with time zone NOT NULL,
	"model" text NOT NULL,
	"swe_p10" real,
	"swe_p50" real,
	"swe_p90" real,
	"members" integer NOT NULL,
	CONSTRAINT "ensemble_6h_run_id_point_id_model_valid_start_pk" PRIMARY KEY("run_id","point_id","model","valid_start")
);
--> statement-breakpoint
CREATE TABLE "forecast_daily_by_model" (
	"point_id" integer NOT NULL,
	"model" text NOT NULL,
	"init_date" date NOT NULL,
	"valid_date" date NOT NULL,
	"lead_days" integer NOT NULL,
	"swe_mm" real,
	"snow_cm" real,
	CONSTRAINT "forecast_daily_by_model_point_id_model_init_date_valid_date_pk" PRIMARY KEY("point_id","model","init_date","valid_date")
);
--> statement-breakpoint
CREATE TABLE "forecast_hourly" (
	"run_id" integer NOT NULL,
	"point_id" integer NOT NULL,
	"valid_time" timestamp with time zone NOT NULL,
	"qpf_mm" real,
	"snowfall_cm_raw" real,
	"temp_c" real,
	"t850_c" real,
	"t700_c" real,
	"freezing_level_m" real,
	"snow_level_m" real,
	"wind_kph" real,
	CONSTRAINT "forecast_hourly_run_id_point_id_valid_time_pk" PRIMARY KEY("run_id","point_id","valid_time")
);
--> statement-breakpoint
CREATE TABLE "forecast_points" (
	"id" serial PRIMARY KEY NOT NULL,
	"resort_id" integer NOT NULL,
	"band" "elevation_band" NOT NULL,
	"lat" double precision NOT NULL,
	"lon" double precision NOT NULL,
	"elev_m" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ingest_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"model" text,
	"init_time" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'running' NOT NULL,
	"error" text,
	"calls_used" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_skill" (
	"resort_id" integer NOT NULL,
	"model" text NOT NULL,
	"lead_bucket" "lead_bucket" NOT NULL,
	"mae_mm" real NOT NULL,
	"bias_mm" real NOT NULL,
	"n" integer NOT NULL,
	"window_end" date NOT NULL,
	CONSTRAINT "model_skill_resort_id_model_lead_bucket_window_end_pk" PRIMARY KEY("resort_id","model","lead_bucket","window_end")
);
--> statement-breakpoint
CREATE TABLE "nws_discussions" (
	"product_id" text PRIMARY KEY NOT NULL,
	"office" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "observations" (
	"triplet" text NOT NULL,
	"date" date NOT NULL,
	"swe_mm" real,
	"depth_cm" real,
	"precip_mm" real,
	"tmin_c" real,
	"tmax_c" real,
	CONSTRAINT "observations_triplet_date_pk" PRIMARY KEY("triplet","date")
);
--> statement-breakpoint
CREATE TABLE "resort_reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"resort_id" integer NOT NULL,
	"reported_at" timestamp with time zone NOT NULL,
	"new_24h_cm" real,
	"new_48h_cm" real,
	"base_depth_cm" real,
	"source" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "resort_stations" (
	"resort_id" integer NOT NULL,
	"triplet" text NOT NULL,
	"distance_km" real NOT NULL,
	"elev_diff_m" integer NOT NULL,
	"weight" real NOT NULL,
	CONSTRAINT "resort_stations_resort_id_triplet_pk" PRIMARY KEY("resort_id","triplet")
);
--> statement-breakpoint
CREATE TABLE "resorts" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"lat" double precision NOT NULL,
	"lon" double precision NOT NULL,
	"base_elev_m" integer NOT NULL,
	"summit_elev_m" integer NOT NULL,
	"timezone" text NOT NULL,
	"region" text NOT NULL,
	"nws_office" text,
	"nws_grid_x" integer,
	"nws_grid_y" integer,
	"avy_center_id" text,
	CONSTRAINT "resorts_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "snotel_stations" (
	"triplet" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"lat" double precision NOT NULL,
	"lon" double precision NOT NULL,
	"elev_m" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "blended_forecast" ADD CONSTRAINT "blended_forecast_point_id_forecast_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."forecast_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ensemble_6h" ADD CONSTRAINT "ensemble_6h_run_id_ingest_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ingest_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ensemble_6h" ADD CONSTRAINT "ensemble_6h_point_id_forecast_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."forecast_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_daily_by_model" ADD CONSTRAINT "forecast_daily_by_model_point_id_forecast_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."forecast_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD CONSTRAINT "forecast_hourly_run_id_ingest_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ingest_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD CONSTRAINT "forecast_hourly_point_id_forecast_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."forecast_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_points" ADD CONSTRAINT "forecast_points_resort_id_resorts_id_fk" FOREIGN KEY ("resort_id") REFERENCES "public"."resorts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_skill" ADD CONSTRAINT "model_skill_resort_id_resorts_id_fk" FOREIGN KEY ("resort_id") REFERENCES "public"."resorts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observations" ADD CONSTRAINT "observations_triplet_snotel_stations_triplet_fk" FOREIGN KEY ("triplet") REFERENCES "public"."snotel_stations"("triplet") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resort_reports" ADD CONSTRAINT "resort_reports_resort_id_resorts_id_fk" FOREIGN KEY ("resort_id") REFERENCES "public"."resorts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resort_stations" ADD CONSTRAINT "resort_stations_resort_id_resorts_id_fk" FOREIGN KEY ("resort_id") REFERENCES "public"."resorts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resort_stations" ADD CONSTRAINT "resort_stations_triplet_snotel_stations_triplet_fk" FOREIGN KEY ("triplet") REFERENCES "public"."snotel_stations"("triplet") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "forecast_daily_by_model_valid_idx" ON "forecast_daily_by_model" USING btree ("valid_date");--> statement-breakpoint
CREATE INDEX "forecast_hourly_valid_time_idx" ON "forecast_hourly" USING btree ("valid_time");--> statement-breakpoint
CREATE UNIQUE INDEX "forecast_points_resort_band_uq" ON "forecast_points" USING btree ("resort_id","band");--> statement-breakpoint
CREATE INDEX "ingest_runs_source_started_idx" ON "ingest_runs" USING btree ("source","started_at");--> statement-breakpoint
CREATE INDEX "nws_discussions_office_issued_idx" ON "nws_discussions" USING btree ("office","issued_at");--> statement-breakpoint
CREATE INDEX "resort_reports_resort_reported_idx" ON "resort_reports" USING btree ("resort_id","reported_at");