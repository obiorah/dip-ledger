CREATE TABLE "platform_admin_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_admin_log" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "platform_admin_log_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"admin_id" uuid,
	"admin_email" text,
	"action" text NOT NULL,
	"tenant_id" uuid,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"before" jsonb,
	"after" jsonb,
	"reason" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_admin_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_admin_sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "platform_admin_two_factors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" uuid NOT NULL,
	"verified" boolean DEFAULT true NOT NULL,
	"failed_verification_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	CONSTRAINT "platform_admin_two_factors_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "platform_admin_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_admins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT true NOT NULL,
	"image" text,
	"two_factor_enabled" boolean DEFAULT false NOT NULL,
	"failed_sign_in_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"last_code_hash" text,
	"deactivated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_admins_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "station_licences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"object_path" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"uploaded_by" uuid NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	CONSTRAINT "station_licences_rejected_why" CHECK (status <> 'rejected' OR reason IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "tenant_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"value" bigint,
	"reason" text NOT NULL,
	"expires_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_by" uuid,
	"ended_at" timestamp with time zone,
	CONSTRAINT "tenant_overrides_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "suspended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "suspended_reason" text;--> statement-breakpoint
ALTER TABLE "billing_notices" ADD COLUMN "message" jsonb;--> statement-breakpoint
ALTER TABLE "platform_admin_accounts" ADD CONSTRAINT "platform_admin_accounts_user_id_platform_admins_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."platform_admins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admin_sessions" ADD CONSTRAINT "platform_admin_sessions_user_id_platform_admins_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."platform_admins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admin_two_factors" ADD CONSTRAINT "platform_admin_two_factors_user_id_platform_admins_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."platform_admins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "station_licences" ADD CONSTRAINT "station_licences_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "station_licences" ADD CONSTRAINT "station_licences_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_overrides" ADD CONSTRAINT "tenant_overrides_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_admin_log_tenant_idx" ON "platform_admin_log" USING btree ("tenant_id","seq");--> statement-breakpoint
CREATE INDEX "station_licences_station_idx" ON "station_licences" USING btree ("tenant_id","station_id","uploaded_at");--> statement-breakpoint
CREATE INDEX "tenant_overrides_tenant_idx" ON "tenant_overrides" USING btree ("tenant_id","created_at");--> statement-breakpoint
SELECT app_private.enable_tenant_rls('station_licences');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('tenant_overrides');
--> statement-breakpoint
-- ADR 0031. What an admin decided, and what an override gives, is kept: only how it ended can be written.
REVOKE UPDATE, DELETE, TRUNCATE ON station_licences, tenant_overrides FROM app_user;
--> statement-breakpoint
GRANT UPDATE (status, reason, decided_by, decided_at) ON station_licences TO app_user;
--> statement-breakpoint
GRANT UPDATE (ended_by, ended_at) ON tenant_overrides TO app_user;
--> statement-breakpoint
-- A platform admin's account is out of reach of everything that serves tenants.
REVOKE ALL ON platform_admins, platform_admin_sessions, platform_admin_accounts, platform_admin_verifications,
  platform_admin_two_factors FROM app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON platform_admins, platform_admin_sessions, platform_admin_accounts,
  platform_admin_verifications, platform_admin_two_factors TO app_console;
--> statement-breakpoint
-- The admin log: both roles add to it, only the console reads it, nobody changes it.
REVOKE SELECT, UPDATE, DELETE, TRUNCATE ON platform_admin_log FROM app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON platform_admin_log TO app_console;
--> statement-breakpoint
CREATE TRIGGER platform_admin_log_append_only BEFORE UPDATE OR DELETE ON platform_admin_log
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER platform_admin_log_no_truncate BEFORE TRUNCATE ON platform_admin_log
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- The platform's own tables.
GRANT SELECT ON plans, plan_versions, plan_version_features, plan_version_limits, addons, addon_versions,
  addon_version_plans, addon_version_features, addon_version_limits, platform_ai_cap_versions, coupons TO app_console;
--> statement-breakpoint
GRANT SELECT, INSERT ON vat_rates, min_app_versions TO app_console;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON platform_settings TO app_console;
--> statement-breakpoint
GRANT SELECT (id, name, email, phone) ON users TO app_console;
--> statement-breakpoint
-- What the console may read of every tenant: named columns, through a policy for its role alone. The list is
-- CONSOLE_READS in packages/db/src/rls-check.ts, which CI compares with what is granted here.
CREATE FUNCTION app_private.console_may_read(target regclass, VARIADIC columns name[]) RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE format('GRANT SELECT (%s) ON %s TO app_console',
    (SELECT string_agg(quote_ident(c), ', ') FROM unnest(columns) c), target);
  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = target AND polname = 'console_read') THEN
    EXECUTE format('CREATE POLICY console_read ON %s FOR SELECT TO app_console USING (true)', target);
  END IF;
END
$fn$;
--> statement-breakpoint
SELECT app_private.console_may_read('tenants', 'id', 'name', 'rc_number', 'planned_stations', 'created_at');
--> statement-breakpoint
SELECT app_private.console_may_read('subscriptions', 'id', 'tenant_id', 'plan_version_id', 'status', 'trial_ends_at', 'current_period_started_at', 'current_period_ends_at', 'billing_interval', 'paid_stations', 'next_plan_version_id', 'next_interval', 'cancel_at_period_end', 'suspended_at', 'suspended_reason', 'created_at');
--> statement-breakpoint
SELECT app_private.console_may_read('subscription_addons', 'tenant_id', 'addon_version_id', 'status', 'started_at', 'ends_at');
--> statement-breakpoint
SELECT app_private.console_may_read('stations', 'id', 'tenant_id', 'name', 'code', 'address', 'state', 'lga', 'nmdpra_licence_no', 'archived_at', 'created_at');
--> statement-breakpoint
SELECT app_private.console_may_read('memberships', 'id', 'tenant_id', 'user_id', 'deactivated_at');
--> statement-breakpoint
SELECT app_private.console_may_read('role_assignments', 'tenant_id', 'membership_id', 'role', 'revoked_at');
--> statement-breakpoint
SELECT app_private.console_may_read('devices', 'tenant_id', 'revoked_at');
--> statement-breakpoint
SELECT app_private.console_may_read('shifts', 'tenant_id');
--> statement-breakpoint
SELECT app_private.console_may_read('mart_sales', 'tenant_id');
--> statement-breakpoint
SELECT app_private.console_may_read('fuel_sales', 'tenant_id');
--> statement-breakpoint
SELECT app_private.console_may_read('audit_log', 'tenant_id', 'server_at');
--> statement-breakpoint
SELECT app_private.console_may_read('billing_bills', 'id', 'tenant_id', 'kind', 'status', 'terms', 'lines', 'net_kobo', 'vat_rate_bp', 'vat_kobo', 'total_kobo', 'due_at', 'by_transfer', 'paid_at', 'created_at');
--> statement-breakpoint
SELECT app_private.console_may_read('billing_payments', 'id', 'tenant_id', 'bill_id', 'reference', 'method', 'status', 'amount_kobo', 'channel', 'failure', 'surplus', 'started_at', 'settled_at');
--> statement-breakpoint
SELECT app_private.console_may_read('billing_invoices', 'id', 'tenant_id', 'number', 'bill_id', 'lines', 'net_kobo', 'vat_kobo', 'total_kobo', 'period_starts_at', 'period_ends_at', 'paid_at');
--> statement-breakpoint
SELECT app_private.console_may_read('billing_coupons', 'tenant_id', 'coupon_id', 'code', 'months_left', 'applied_at');
--> statement-breakpoint
SELECT app_private.console_may_read('station_licences', 'id', 'tenant_id', 'station_id', 'object_path', 'content_type', 'size_bytes', 'status', 'reason', 'uploaded_at', 'decided_at');
--> statement-breakpoint
SELECT app_private.console_may_read('tenant_overrides', 'id', 'tenant_id', 'kind', 'key', 'value', 'reason', 'expires_at', 'created_at', 'ended_at');
