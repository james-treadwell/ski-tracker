ALTER TABLE "blended_forecast" ADD COLUMN "temp_c" real;--> statement-breakpoint
ALTER TABLE "blended_forecast" ADD COLUMN "wind_kph" real;--> statement-breakpoint
ALTER TABLE "blended_forecast" ADD COLUMN "gust_kph" real;--> statement-breakpoint
ALTER TABLE "blended_forecast" ADD COLUMN "wind_dir_deg" real;--> statement-breakpoint
ALTER TABLE "blended_forecast" ADD COLUMN "rh_pct" real;--> statement-breakpoint
ALTER TABLE "blended_forecast" ADD COLUMN "cloud_pct" real;--> statement-breakpoint
ALTER TABLE "blended_forecast" ADD COLUMN "weather_code" smallint;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD COLUMN "rh_pct" real;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD COLUMN "cloud_pct" real;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD COLUMN "weather_code" smallint;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD COLUMN "gust_kph" real;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD COLUMN "wind_dir_deg" real;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD COLUMN "wind_850_kph" real;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD COLUMN "wind_850_dir_deg" real;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD COLUMN "wind_700_kph" real;--> statement-breakpoint
ALTER TABLE "forecast_hourly" ADD COLUMN "wind_700_dir_deg" real;