CREATE TABLE "accounts" (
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
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"active_tenant_id" uuid,
	"device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"failed_sign_in_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_version_features" (
	"plan_version_id" uuid NOT NULL,
	"feature_key" text NOT NULL,
	"enabled" boolean NOT NULL,
	CONSTRAINT "plan_version_features_plan_version_id_feature_key_pk" PRIMARY KEY("plan_version_id","feature_key")
);
--> statement-breakpoint
CREATE TABLE "plan_version_limits" (
	"plan_version_id" uuid NOT NULL,
	"limit_key" text NOT NULL,
	"value" bigint,
	CONSTRAINT "plan_version_limits_plan_version_id_limit_key_pk" PRIMARY KEY("plan_version_id","limit_key")
);
--> statement-breakpoint
CREATE TABLE "plan_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"price_per_station_kobo" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_versions_plan_id_version_unique" UNIQUE("plan_id","version")
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"display_order" integer NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plans_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"name" text NOT NULL,
	"secret_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "devices_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"email" text,
	"name" text,
	"role" text DEFAULT 'member' NOT NULL,
	"roles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"token_hash" text,
	"code_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"inviter_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_membership_id" uuid,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	CONSTRAINT "invitations_tenant_id_token_hash_key" UNIQUE("tenant_id","token_hash"),
	CONSTRAINT "invitations_tenant_id_code_hash_key" UNIQUE("tenant_id","code_hash")
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"staff_number" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deactivated_at" timestamp with time zone,
	"deactivated_by" uuid,
	CONSTRAINT "memberships_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "memberships_tenant_id_user_id_key" UNIQUE("tenant_id","user_id"),
	CONSTRAINT "memberships_tenant_id_staff_number_key" UNIQUE("tenant_id","staff_number")
);
--> statement-breakpoint
CREATE TABLE "pin_lockouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"locked_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pin_lockouts_membership_id_device_id_key" UNIQUE("membership_id","device_id")
);
--> statement-breakpoint
CREATE TABLE "role_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"role" text NOT NULL,
	"station_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid
);
--> statement-breakpoint
CREATE TABLE "staff_pins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"pin_hash" text NOT NULL,
	"must_change" boolean DEFAULT false NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"set_by" uuid,
	CONSTRAINT "staff_pins_membership_id_key" UNIQUE("membership_id")
);
--> statement-breakpoint
CREATE TABLE "stations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stations_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"tenant_id" uuid NOT NULL,
	"user_id" uuid,
	"device_id" uuid,
	"station_id" uuid,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"before" jsonb,
	"after" jsonb,
	"reason" text,
	"server_at" timestamp with time zone DEFAULT now() NOT NULL,
	"device_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plan_version_id" uuid NOT NULL,
	"status" text NOT NULL,
	"trial_ends_at" timestamp with time zone,
	"current_period_ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_tenant_id_unique" UNIQUE("tenant_id")
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "slug" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "logo" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "metadata" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "rc_number" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "tin" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "trading_day_start" time DEFAULT '06:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "currency_display" text DEFAULT 'symbol' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "receipt_footer" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "device_idle_minutes" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_version_features" ADD CONSTRAINT "plan_version_features_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_version_limits" ADD CONSTRAINT "plan_version_limits_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_versions" ADD CONSTRAINT "plan_versions_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pin_lockouts" ADD CONSTRAINT "pin_lockouts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pin_lockouts" ADD CONSTRAINT "pin_lockouts_membership_fk" FOREIGN KEY ("tenant_id","membership_id") REFERENCES "public"."memberships"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pin_lockouts" ADD CONSTRAINT "pin_lockouts_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_membership_fk" FOREIGN KEY ("tenant_id","membership_id") REFERENCES "public"."memberships"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_pins" ADD CONSTRAINT "staff_pins_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_pins" ADD CONSTRAINT "staff_pins_membership_fk" FOREIGN KEY ("tenant_id","membership_id") REFERENCES "public"."memberships"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stations" ADD CONSTRAINT "stations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_tenant_id_server_at_idx" ON "audit_log" USING btree ("tenant_id","server_at");--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_slug_unique" UNIQUE("slug");--> statement-breakpoint
-- ---------------------------------------------------------------------------------------------
-- Hand-written below this line: constraints, RLS, grants and seed data drizzle-kit can't express.
-- One-way, like every migration here (drizzle-kit has no down migrations).
-- ---------------------------------------------------------------------------------------------

-- PLT-01: every tenant table gets the one tenant policy.
SELECT app_private.enable_tenant_rls('stations');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('memberships');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('role_assignments');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('invitations');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('devices');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('staff_pins');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('pin_lockouts');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('audit_log');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('subscriptions');
--> statement-breakpoint

-- PLT-08 / ROLE-06: with no tenant set, a signed-in user reads their own active memberships and the
-- tenants they belong to, for the tenant switcher. With a tenant set these add nothing, so no request
-- in a tenant ever sees another tenant's rows. Allow-listed by name and expression in rls-check.ts.
CREATE POLICY own_memberships ON memberships FOR SELECT TO PUBLIC
  USING (nullif(current_setting('app.tenant_id', true), '') IS NULL
         AND deactivated_at IS NULL
         AND user_id = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY member_tenants ON tenants FOR SELECT TO PUBLIC
  USING (nullif(current_setting('app.tenant_id', true), '') IS NULL
         AND id IN (SELECT m.tenant_id FROM memberships m
                     WHERE m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
                       AND m.deactivated_at IS NULL));
--> statement-breakpoint

-- PLT-12: the audit log is append-only. app_user may insert and read, nothing else, and the trigger
-- refuses changes from every role, the owner included.
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM app_user;
--> statement-breakpoint
CREATE FUNCTION app_private.refuse_change() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint

-- BIL-01 / BIL-12: the plan catalogue is platform data. The app reads it; only migrations and the
-- admin console (P1.8) change it.
REVOKE INSERT, UPDATE, DELETE ON plans, plan_versions, plan_version_features, plan_version_limits FROM app_user;
--> statement-breakpoint

-- Values the PRD fixes.
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role = 'member');
--> statement-breakpoint
ALTER TABLE role_assignments ADD CONSTRAINT role_assignments_role_check CHECK (
  (role = 'owner' AND station_id IS NULL)
  OR (role IN ('station_manager', 'pump_attendant', 'mart_cashier', 'storekeeper') AND station_id IS NOT NULL)
  OR role = 'accountant');
--> statement-breakpoint
CREATE UNIQUE INDEX role_assignments_active_key ON role_assignments
  (tenant_id, membership_id, role, coalesce(station_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE revoked_at IS NULL;
--> statement-breakpoint
ALTER TABLE invitations ADD CONSTRAINT invitations_status_check CHECK (status IN ('pending', 'accepted', 'revoked'));
--> statement-breakpoint
ALTER TABLE invitations ADD CONSTRAINT invitations_kind_check CHECK (
  (email IS NOT NULL AND token_hash IS NOT NULL AND code_hash IS NULL)
  OR (email IS NULL AND code_hash IS NOT NULL AND token_hash IS NULL));
--> statement-breakpoint
ALTER TABLE invitations ADD CONSTRAINT invitations_role_check CHECK (role = 'member');
--> statement-breakpoint
-- TODO(PRD-GAP): PLT-14 names "currency display" without its options; symbol (₦) or code (NGN) for now.
ALTER TABLE tenants ADD CONSTRAINT tenants_currency_display_check CHECK (currency_display IN ('symbol', 'code'));
--> statement-breakpoint
ALTER TABLE tenants ADD CONSTRAINT tenants_device_idle_minutes_check CHECK (device_idle_minutes > 0);
--> statement-breakpoint
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_status_check
  CHECK (status IN ('trialing', 'active', 'past_due', 'read_only', 'cancelled'));
--> statement-breakpoint
ALTER TABLE plans ADD CONSTRAINT plans_status_check CHECK (status IN ('draft', 'active', 'retired'));
--> statement-breakpoint
ALTER TABLE plan_version_limits ADD CONSTRAINT plan_version_limits_value_check CHECK (value IS NULL OR value >= 0);
--> statement-breakpoint
ALTER TABLE plan_versions ADD CONSTRAINT plan_versions_price_check CHECK (price_per_station_kobo >= 0);
--> statement-breakpoint

-- BIL-01: new platforms start with Starter, Growth and Enterprise. Fixed ids so later migrations
-- and tests can name them.
-- TODO(PRD-GAP): BIL-01 says the plans match "the spec's tiers", but the PRD gives no prices or
-- limits. Prices are 0 kobo and every limit is unlimited (null) until the product owner sets them;
-- the AI cap is 0 because AI is a Phase 2 add-on (BIL-11). Phase 1 modules are on every plan.
INSERT INTO plans (id, key, name, display_order, status) VALUES
  ('00000000-0000-4000-8000-000000000001', 'starter', 'Starter', 1, 'active'),
  ('00000000-0000-4000-8000-000000000002', 'growth', 'Growth', 2, 'active'),
  ('00000000-0000-4000-8000-000000000003', 'enterprise', 'Enterprise', 3, 'active');
--> statement-breakpoint
INSERT INTO plan_versions (id, plan_id, version, price_per_station_kobo) VALUES
  ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000001', 1, 0),
  ('00000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000002', 1, 0),
  ('00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000003', 1, 0);
--> statement-breakpoint
INSERT INTO plan_version_features (plan_version_id, feature_key, enabled)
SELECT v.id, f.key, true
  FROM plan_versions v CROSS JOIN (VALUES ('forecourt.shifts'), ('mart.pos')) AS f(key);
--> statement-breakpoint
INSERT INTO plan_version_limits (plan_version_id, limit_key, value)
SELECT v.id, l.key, CASE WHEN l.key = 'ai_monthly_cap_kobo' THEN 0 ELSE NULL END
  FROM plan_versions v
  CROSS JOIN (VALUES ('stations'), ('users'), ('devices'), ('ai_monthly_cap_kobo'), ('storage_gb'),
                     ('api_calls_per_day')) AS l(key);
--> statement-breakpoint
ALTER TABLE invitations ADD CONSTRAINT invitations_roles_present
  CHECK (jsonb_typeof(roles) = 'array' AND jsonb_array_length(roles) > 0);
