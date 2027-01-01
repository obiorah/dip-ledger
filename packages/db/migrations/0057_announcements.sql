CREATE TABLE "announcements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"plan_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_by" uuid,
	"stopped_at" timestamp with time zone,
	CONSTRAINT "announcements_kind" CHECK (kind IN ('banner', 'release_note')),
	CONSTRAINT "announcements_dates" CHECK (ends_at > starts_at)
);
--> statement-breakpoint
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- ADM-08: the console writes one and may stop it; the API only reads them.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON announcements FROM app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (stopped_at, stopped_by) ON announcements TO app_console;
