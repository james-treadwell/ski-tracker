CREATE TABLE "blend_archive" (
	"point_id" integer NOT NULL,
	"valid_time" timestamp with time zone NOT NULL,
	"snow_cm" real NOT NULL,
	"swe_mm" real NOT NULL,
	"temp_c" real,
	"lead_h" smallint NOT NULL,
	CONSTRAINT "blend_archive_point_id_valid_time_pk" PRIMARY KEY("point_id","valid_time")
);
--> statement-breakpoint
ALTER TABLE "blend_archive" ADD CONSTRAINT "blend_archive_point_id_forecast_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."forecast_points"("id") ON DELETE cascade ON UPDATE no action;