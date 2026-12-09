CREATE TABLE "alert_state" (
	"key" text PRIMARY KEY NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"last_sent_at" timestamp with time zone NOT NULL,
	"summary" text NOT NULL
);
