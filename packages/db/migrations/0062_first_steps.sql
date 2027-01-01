CREATE TABLE "first_steps" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"anonymous_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"sent" text[] DEFAULT '{}' NOT NULL,
	"next_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "first_steps_anonymous_id_unique" UNIQUE("anonymous_id")
);
--> statement-breakpoint
CREATE INDEX "first_steps_next_at_idx" ON "first_steps" USING btree ("next_at");
--> statement-breakpoint
-- ONB-08: the random id of a business never changes, and a step that was told is not untold.
REVOKE UPDATE, DELETE, TRUNCATE ON first_steps FROM app_user;
--> statement-breakpoint
GRANT UPDATE (sent, next_at) ON first_steps TO app_user;
