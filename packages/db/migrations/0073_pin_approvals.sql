CREATE TABLE "pin_approval_denials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"denied_by" uuid NOT NULL,
	"note" text,
	"denied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pin_approval_denials_approval_key" UNIQUE("tenant_id","approval_id")
);
--> statement-breakpoint
CREATE TABLE "pin_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"table_name" text NOT NULL,
	"record_id" uuid NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"about" text NOT NULL,
	"approver_id" uuid NOT NULL,
	"asked_by" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"problem" text,
	CONSTRAINT "pin_approvals_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pin_approvals_record_key" UNIQUE("tenant_id","table_name","record_id")
);
--> statement-breakpoint
ALTER TABLE "pin_approval_denials" ADD CONSTRAINT "pin_approval_denials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pin_approval_denials" ADD CONSTRAINT "pin_approval_denials_approval_fk" FOREIGN KEY ("tenant_id","approval_id") REFERENCES "public"."pin_approvals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pin_approvals" ADD CONSTRAINT "pin_approvals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pin_approvals" ADD CONSTRAINT "pin_approvals_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pin_approvals" ADD CONSTRAINT "pin_approvals_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pin_approvals_approver_idx" ON "pin_approvals" USING btree ("tenant_id","approver_id","received_at");
--> statement-breakpoint
-- Append-only: what a phone said, and what the manager named says about it.
REVOKE UPDATE, DELETE, TRUNCATE ON pin_approvals, pin_approval_denials FROM app_user;
--> statement-breakpoint
CREATE TRIGGER pin_approvals_append_only BEFORE UPDATE OR DELETE ON pin_approvals
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER pin_approvals_no_truncate BEFORE TRUNCATE ON pin_approvals
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('pin_approvals');
--> statement-breakpoint
CREATE TRIGGER pin_approval_denials_append_only BEFORE UPDATE OR DELETE ON pin_approval_denials
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER pin_approval_denials_no_truncate BEFORE TRUNCATE ON pin_approval_denials
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('pin_approval_denials');
