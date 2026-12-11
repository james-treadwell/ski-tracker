CREATE TYPE "public"."resort_tier" AS ENUM('tracked', 'on_demand');--> statement-breakpoint
ALTER TABLE "resorts" ADD COLUMN "tier" "resort_tier" DEFAULT 'on_demand' NOT NULL;--> statement-breakpoint
ALTER TABLE "resorts" ADD COLUMN "state" text;--> statement-breakpoint
ALTER TABLE "resorts" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "resorts" ADD COLUMN "source_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "resorts_source_uq" ON "resorts" USING btree ("source","source_id");--> statement-breakpoint
-- Every row before this migration was seeded by hand, and the seed stored the state code in region.
UPDATE "resorts" SET "tier" = 'tracked', "state" = "region";--> statement-breakpoint
ALTER TABLE "resorts" ALTER COLUMN "state" SET NOT NULL;
