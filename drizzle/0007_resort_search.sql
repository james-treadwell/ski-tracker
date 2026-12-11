-- pg_trgm provides gin_trgm_ops for the indexes below and the similarity operators search ranks with.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
ALTER TABLE "resorts" ADD COLUMN "aliases" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX "resorts_name_trgm_idx" ON "resorts" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "resorts_aliases_trgm_idx" ON "resorts" USING gin ("aliases" gin_trgm_ops);