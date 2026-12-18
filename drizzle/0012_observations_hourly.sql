CREATE TABLE "observations_hourly" (
	"triplet" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"swe_mm" real,
	"depth_cm" real,
	"temp_c" real,
	CONSTRAINT "observations_hourly_triplet_observed_at_pk" PRIMARY KEY("triplet","observed_at")
);
--> statement-breakpoint
ALTER TABLE "observations_hourly" ADD CONSTRAINT "observations_hourly_triplet_snotel_stations_triplet_fk" FOREIGN KEY ("triplet") REFERENCES "public"."snotel_stations"("triplet") ON DELETE cascade ON UPDATE no action;