CREATE TABLE "device_entitlement_syncs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"features" jsonb NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "uploaded_by" uuid;--> statement-breakpoint
ALTER TABLE "sync_uploads" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "device_entitlement_syncs" ADD CONSTRAINT "device_entitlement_syncs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_entitlement_syncs" ADD CONSTRAINT "device_entitlement_syncs_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_entitlement_syncs_device_idx" ON "device_entitlement_syncs" USING btree ("tenant_id","device_id","synced_at");--> statement-breakpoint

-- Hand-written below. Reversible: drop device_entitlement_syncs and the two new columns.

-- BR-SUB-09: which entitlements each device was shown, and when. Tenant data, append-only: a row is
-- a fact about what was handed over.
SELECT app_private.enable_tenant_rls('device_entitlement_syncs');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON device_entitlement_syncs FROM app_user;
--> statement-breakpoint
CREATE TRIGGER device_entitlement_syncs_append_only BEFORE UPDATE OR DELETE ON device_entitlement_syncs
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER device_entitlement_syncs_no_truncate BEFORE TRUNCATE ON device_entitlement_syncs
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
