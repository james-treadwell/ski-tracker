CREATE TABLE "resort_views" (
	"resort_id" integer NOT NULL,
	"day" date NOT NULL,
	"views" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "resort_views_resort_id_day_pk" PRIMARY KEY("resort_id","day")
);
--> statement-breakpoint
ALTER TABLE "resort_views" ADD CONSTRAINT "resort_views_resort_id_resorts_id_fk" FOREIGN KEY ("resort_id") REFERENCES "public"."resorts"("id") ON DELETE cascade ON UPDATE no action;