CREATE TABLE "promotion_plans" (
	"id" serial PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"applied" boolean NOT NULL,
	"plan" jsonb NOT NULL
);
