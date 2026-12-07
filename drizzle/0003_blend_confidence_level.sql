CREATE TYPE "public"."confidence_level" AS ENUM('high', 'medium', 'low');--> statement-breakpoint
ALTER TABLE "blended_forecast" ADD COLUMN "confidence_level" "confidence_level";