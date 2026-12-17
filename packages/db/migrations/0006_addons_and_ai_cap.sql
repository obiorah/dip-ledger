CREATE TABLE "addon_version_features" (
	"addon_version_id" uuid NOT NULL,
	"feature_key" text NOT NULL,
	"enabled" boolean NOT NULL,
	CONSTRAINT "addon_version_features_addon_version_id_feature_key_pk" PRIMARY KEY("addon_version_id","feature_key")
);
--> statement-breakpoint
CREATE TABLE "addon_version_limits" (
	"addon_version_id" uuid NOT NULL,
	"limit_key" text NOT NULL,
	"value" bigint,
	"follows_platform" boolean DEFAULT false NOT NULL,
	CONSTRAINT "addon_version_limits_addon_version_id_limit_key_pk" PRIMARY KEY("addon_version_id","limit_key")
);
--> statement-breakpoint
CREATE TABLE "addon_version_plans" (
	"addon_version_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	CONSTRAINT "addon_version_plans_addon_version_id_plan_id_pk" PRIMARY KEY("addon_version_id","plan_id")
);
--> statement-breakpoint
CREATE TABLE "addon_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"addon_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"price_per_station_kobo" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "addon_versions_addon_id_version_unique" UNIQUE("addon_id","version")
);
--> statement-breakpoint
CREATE TABLE "addons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"display_order" integer NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "addons_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "platform_ai_cap_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"value_kobo" bigint NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"notice_sent_at" timestamp with time zone,
	"grandfather" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscription_addons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"addon_version_id" uuid NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"current_period_started_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Moved above the foreign keys: subscription_addons_subscription_fk needs it.
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_id_key" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "addon_version_features" ADD CONSTRAINT "addon_version_features_addon_version_id_addon_versions_id_fk" FOREIGN KEY ("addon_version_id") REFERENCES "public"."addon_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "addon_version_limits" ADD CONSTRAINT "addon_version_limits_addon_version_id_addon_versions_id_fk" FOREIGN KEY ("addon_version_id") REFERENCES "public"."addon_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "addon_version_plans" ADD CONSTRAINT "addon_version_plans_addon_version_id_addon_versions_id_fk" FOREIGN KEY ("addon_version_id") REFERENCES "public"."addon_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "addon_version_plans" ADD CONSTRAINT "addon_version_plans_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "addon_versions" ADD CONSTRAINT "addon_versions_addon_id_addons_id_fk" FOREIGN KEY ("addon_id") REFERENCES "public"."addons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_addons" ADD CONSTRAINT "subscription_addons_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_addons" ADD CONSTRAINT "subscription_addons_addon_version_id_addon_versions_id_fk" FOREIGN KEY ("addon_version_id") REFERENCES "public"."addon_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_addons" ADD CONSTRAINT "subscription_addons_subscription_fk" FOREIGN KEY ("tenant_id","subscription_id") REFERENCES "public"."subscriptions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_ai_cap_versions_effective_at_idx" ON "platform_ai_cap_versions" USING btree ("effective_at");--> statement-breakpoint

-- Hand-written below. One-way: the Enterprise AI cap update at the end does not record the old value
-- (0, from 0005_plan_limits).

-- Add-ons are platform data, like the plan catalogue: app_user may read them, never change them
-- (the admin console uses its own connection; ADM-05, ADM-12).
REVOKE INSERT, UPDATE, DELETE ON addons, addon_versions, addon_version_plans, addon_version_features, addon_version_limits FROM app_user;
--> statement-breakpoint
ALTER TABLE addons ADD CONSTRAINT addons_status_check CHECK (status IN ('draft', 'active', 'retired'));
--> statement-breakpoint
ALTER TABLE addon_versions ADD CONSTRAINT addon_versions_price_check CHECK (price_per_station_kobo >= 0);
--> statement-breakpoint
-- ADM-12: only the AI monthly cap can follow the platform-wide value, and a following row has no value
-- of its own.
ALTER TABLE addon_version_limits ADD CONSTRAINT addon_version_limits_follows_platform_check
  CHECK (NOT follows_platform OR (limit_key = 'ai_monthly_cap_kobo' AND value IS NULL));
--> statement-breakpoint
ALTER TABLE addon_version_limits ADD CONSTRAINT addon_version_limits_value_check CHECK (value IS NULL OR value >= 0);
--> statement-breakpoint

-- ADM-12: the platform-wide AI cap is append-only; a change is a new row (its own audit trail).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON platform_ai_cap_versions FROM app_user;
--> statement-breakpoint
ALTER TABLE platform_ai_cap_versions ADD CONSTRAINT platform_ai_cap_versions_value_check CHECK (value_kobo >= 0);
--> statement-breakpoint
CREATE TRIGGER platform_ai_cap_versions_append_only BEFORE UPDATE OR DELETE ON platform_ai_cap_versions
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER platform_ai_cap_versions_no_truncate BEFORE TRUNCATE ON platform_ai_cap_versions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- TODO(ADM-12): no platform-wide AI cap value is seeded; until the platform admin sets one in the
-- admin console (ADM sprint), an add-on that follows the platform grants a cap of 0 (fail closed).

-- A tenant's add-ons: tenant data, under RLS like the subscription they hang off.
SELECT app_private.enable_tenant_rls('subscription_addons');
--> statement-breakpoint
ALTER TABLE subscription_addons ADD CONSTRAINT subscription_addons_status_check CHECK (status IN ('active', 'cancelled'));
--> statement-breakpoint
CREATE INDEX subscription_addons_tenant_idx ON subscription_addons (tenant_id);
--> statement-breakpoint

-- Enterprise AI monthly cap: 1,000,000 kobo (₦10,000) per station per month. CTO decision,
-- 18 Dec 2026; resolves the TODO(PRD-GAP) left in 0005_plan_limits. Scaled by stations like the other
-- per-station limits (BIL-12).
UPDATE plan_version_limits SET value = 1000000
  WHERE plan_version_id = '00000000-0000-4000-8000-000000000103' AND limit_key = 'ai_monthly_cap_kobo';
