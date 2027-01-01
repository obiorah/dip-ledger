CREATE TABLE "report_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"report_key" text NOT NULL,
	"station_id" uuid,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"format" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"filename" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	CONSTRAINT "report_exports_format" CHECK (format IN ('xlsx', 'pdf')),
	CONSTRAINT "report_exports_status" CHECK (status IN ('pending', 'ready', 'failed', 'expired')),
	CONSTRAINT "report_exports_days" CHECK (from_day <= to_day),
	CONSTRAINT "report_exports_ready" CHECK (status <> 'ready' OR (filename IS NOT NULL AND expires_at IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_exports_status_idx" ON "report_exports" USING btree ("tenant_id","status");
--> statement-breakpoint

-- RPT-12: tenant isolation (hard rule 2).
SELECT app_private.enable_tenant_rls('report_exports');
--> statement-breakpoint
-- What was asked never changes and the row is never deleted; only how the file fared is written.
REVOKE UPDATE, DELETE, TRUNCATE ON report_exports FROM app_user;
--> statement-breakpoint
GRANT UPDATE (status, attempts, last_error, filename, ready_at, expires_at) ON report_exports TO app_user;
