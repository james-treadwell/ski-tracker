CREATE TABLE "open_meteo_on_demand" (
	"day" date PRIMARY KEY NOT NULL,
	"calls" numeric(10, 2) DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ingest_runs" ADD COLUMN "resort_id" integer;--> statement-breakpoint
ALTER TABLE "resorts" ADD COLUMN "refresh_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ingest_runs" ADD CONSTRAINT "ingest_runs_resort_id_resorts_id_fk" FOREIGN KEY ("resort_id") REFERENCES "public"."resorts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingest_runs_resort_idx" ON "ingest_runs" USING btree ("resort_id");