ALTER TABLE "addon_version_features" DROP CONSTRAINT "addon_version_features_addon_version_id_addon_versions_id_fk";
--> statement-breakpoint
ALTER TABLE "addon_version_limits" DROP CONSTRAINT "addon_version_limits_addon_version_id_addon_versions_id_fk";
--> statement-breakpoint
ALTER TABLE "addon_version_features" DROP CONSTRAINT "addon_version_features_addon_version_id_feature_key_pk";
--> statement-breakpoint
ALTER TABLE "addon_version_limits" DROP CONSTRAINT "addon_version_limits_addon_version_id_limit_key_pk";
--> statement-breakpoint
-- BIL-13, BR-SUB-11: an add-on's terms are now said for each plan it goes on. What was said once so far holds for
-- every plan it can be added to. One-way: the version's plans and their rows are kept as new rows.
ALTER TABLE "addon_version_features" ADD COLUMN "plan_id" uuid;
--> statement-breakpoint
ALTER TABLE "addon_version_limits" ADD COLUMN "plan_id" uuid;
--> statement-breakpoint
INSERT INTO addon_version_features (addon_version_id, plan_id, feature_key, enabled)
SELECT f.addon_version_id, p.plan_id, f.feature_key, f.enabled
  FROM addon_version_features f JOIN addon_version_plans p USING (addon_version_id);
--> statement-breakpoint
DELETE FROM addon_version_features WHERE plan_id IS NULL;
--> statement-breakpoint
INSERT INTO addon_version_limits (addon_version_id, plan_id, limit_key, value, follows_platform)
SELECT l.addon_version_id, p.plan_id, l.limit_key, l.value, l.follows_platform
  FROM addon_version_limits l JOIN addon_version_plans p USING (addon_version_id);
--> statement-breakpoint
DELETE FROM addon_version_limits WHERE plan_id IS NULL;
--> statement-breakpoint
ALTER TABLE "addon_version_features" ADD CONSTRAINT "addon_version_features_addon_version_id_plan_id_feature_key_pk" PRIMARY KEY("addon_version_id","plan_id","feature_key");
--> statement-breakpoint
ALTER TABLE "addon_version_limits" ADD CONSTRAINT "addon_version_limits_addon_version_id_plan_id_limit_key_pk" PRIMARY KEY("addon_version_id","plan_id","limit_key");
--> statement-breakpoint
ALTER TABLE "addon_version_features" ADD CONSTRAINT "addon_version_features_plan_fk" FOREIGN KEY ("addon_version_id","plan_id") REFERENCES "public"."addon_version_plans"("addon_version_id","plan_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "addon_version_limits" ADD CONSTRAINT "addon_version_limits_plan_fk" FOREIGN KEY ("addon_version_id","plan_id") REFERENCES "public"."addon_version_plans"("addon_version_id","plan_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "addon_change_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"addon_version_id" uuid,
	"ai_cap_version_id" uuid,
	"outcome" text NOT NULL,
	"noticed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "addon_change_notices_version_once" UNIQUE("tenant_id","addon_version_id"),
	CONSTRAINT "addon_change_notices_cap_once" UNIQUE("tenant_id","ai_cap_version_id")
);
--> statement-breakpoint
ALTER TABLE "addon_versions" ADD COLUMN "mode" text DEFAULT 'renewal' NOT NULL;
--> statement-breakpoint
ALTER TABLE "addon_change_notices" ADD CONSTRAINT "addon_change_notices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "addon_change_notices" ADD CONSTRAINT "addon_change_notices_addon_version_id_addon_versions_id_fk" FOREIGN KEY ("addon_version_id") REFERENCES "public"."addon_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "addon_change_notices" ADD CONSTRAINT "addon_change_notices_ai_cap_version_id_platform_ai_cap_versions_id_fk" FOREIGN KEY ("ai_cap_version_id") REFERENCES "public"."platform_ai_cap_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('addon_change_notices');
--> statement-breakpoint
ALTER TABLE addon_change_notices
  ADD CONSTRAINT addon_change_notices_outcome_known CHECK (outcome IN ('now', 'renewal', 'stays')),
  ADD CONSTRAINT addon_change_notices_one_thing CHECK (num_nonnulls(addon_version_id, ai_cap_version_id) = 1);
--> statement-breakpoint
-- What a business was told, and when, never changes.
REVOKE UPDATE, DELETE, TRUNCATE ON addon_change_notices FROM app_user;
--> statement-breakpoint
ALTER TABLE addon_versions ADD CONSTRAINT addon_versions_mode_known CHECK (mode IN ('renewal', 'grandfather'));
--> statement-breakpoint
ALTER TABLE billing_bills DROP CONSTRAINT billing_bills_kind_known;
--> statement-breakpoint
ALTER TABLE billing_bills
  ADD CONSTRAINT billing_bills_kind_known CHECK (kind IN ('subscribe', 'renewal', 'stations', 'upgrade', 'addon'));
--> statement-breakpoint
-- ADM-05, ADM-12 (ADR 0033): the console adds versions and values and never changes one. An add-on has a name, a
-- place and a status.
GRANT INSERT ON addons, addon_versions, addon_version_plans, addon_version_features, addon_version_limits,
  platform_ai_cap_versions TO app_console;
--> statement-breakpoint
GRANT UPDATE (name, display_order, status) ON addons TO app_console;
--> statement-breakpoint
SELECT app_private.console_may_read('subscription_addons', 'current_period_started_at');
--> statement-breakpoint
SELECT app_private.console_may_read('addon_change_notices', 'tenant_id', 'ai_cap_version_id', 'noticed_at');
