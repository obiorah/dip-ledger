CREATE TABLE "business_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"filename" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	CONSTRAINT "business_exports_status" CHECK (status IN ('pending', 'ready', 'failed', 'expired')),
	CONSTRAINT "business_exports_ready" CHECK (status <> 'ready' OR (filename IS NOT NULL AND expires_at IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "business_exports" ADD CONSTRAINT "business_exports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "business_exports_one_pending" ON "business_exports" USING btree ("tenant_id") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "business_exports_tenant_idx" ON "business_exports" USING btree ("tenant_id","requested_at");
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('business_exports');
--> statement-breakpoint
-- NFR-08: who asked never changes and the row is never deleted; only how the file fared is written.
REVOKE UPDATE, DELETE, TRUNCATE ON business_exports FROM app_user;
--> statement-breakpoint
GRANT UPDATE (status, attempts, last_error, filename, ready_at, expires_at) ON business_exports TO app_user;
