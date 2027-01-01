CREATE TABLE "support_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"access" text NOT NULL,
	"granted_by" uuid NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_by" uuid,
	"ended_at" timestamp with time zone,
	CONSTRAINT "support_grants_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "support_grants_access" CHECK (access IN ('read', 'write')),
	CONSTRAINT "support_grants_hours" CHECK (expires_at <= granted_at + interval '24 hours')
);
--> statement-breakpoint
ALTER TABLE "support_grants" ADD CONSTRAINT "support_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_grants_tenant_idx" ON "support_grants" USING btree ("tenant_id","expires_at");--> statement-breakpoint
SELECT app_private.enable_tenant_rls('support_grants');
--> statement-breakpoint
-- ADM-06, ADR 0031: what was granted never changes, only its end.
REVOKE UPDATE, DELETE, TRUNCATE ON support_grants FROM app_user;
--> statement-breakpoint
GRANT UPDATE (ended_by, ended_at) ON support_grants TO app_user;
--> statement-breakpoint
SELECT app_private.console_may_read('support_grants', 'id', 'tenant_id', 'access', 'expires_at', 'ended_at');
