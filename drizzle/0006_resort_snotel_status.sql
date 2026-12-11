CREATE TYPE "public"."snotel_status" AS ENUM('linked', 'none_within_50km', 'not_covered');--> statement-breakpoint
ALTER TABLE "resorts" ADD COLUMN "snotel_status" "snotel_status";--> statement-breakpoint
-- Every tracked resort was seeded with 1–3 station links before this migration.
UPDATE "resorts" SET "snotel_status" = 'linked' WHERE "tier" = 'tracked';
