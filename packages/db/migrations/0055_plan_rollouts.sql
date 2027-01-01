CREATE TABLE "plan_rollouts" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "plan_rollouts_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"mode" text NOT NULL,
	"from_version_id" uuid,
	"to_version_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduled_plan_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"rollout_seq" bigint NOT NULL,
	"from_version_id" uuid NOT NULL,
	"to_version_id" uuid NOT NULL,
	"status" text NOT NULL,
	"notice_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applies_from" timestamp with time zone,
	"settled_at" timestamp with time zone,
	CONSTRAINT "scheduled_plan_changes_once" UNIQUE("tenant_id","rollout_seq")
);
--> statement-breakpoint
ALTER TABLE "plan_rollouts" ADD CONSTRAINT "plan_rollouts_from_version_id_plan_versions_id_fk" FOREIGN KEY ("from_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_rollouts" ADD CONSTRAINT "plan_rollouts_to_version_id_plan_versions_id_fk" FOREIGN KEY ("to_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_plan_changes" ADD CONSTRAINT "scheduled_plan_changes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_plan_changes" ADD CONSTRAINT "scheduled_plan_changes_rollout_seq_plan_rollouts_seq_fk" FOREIGN KEY ("rollout_seq") REFERENCES "public"."plan_rollouts"("seq") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_plan_changes" ADD CONSTRAINT "scheduled_plan_changes_from_version_id_plan_versions_id_fk" FOREIGN KEY ("from_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_plan_changes" ADD CONSTRAINT "scheduled_plan_changes_to_version_id_plan_versions_id_fk" FOREIGN KEY ("to_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scheduled_plan_changes_one_pending" ON "scheduled_plan_changes" USING btree ("tenant_id") WHERE status = 'pending';--> statement-breakpoint
SELECT app_private.enable_tenant_rls('scheduled_plan_changes');
--> statement-breakpoint
ALTER TABLE scheduled_plan_changes
  ADD CONSTRAINT scheduled_plan_changes_status_known CHECK (status IN ('pending', 'applied', 'kept', 'replaced')),
  ADD CONSTRAINT scheduled_plan_changes_waits CHECK (status <> 'pending' OR applies_from IS NOT NULL);
--> statement-breakpoint
ALTER TABLE plan_rollouts
  ADD CONSTRAINT plan_rollouts_mode_known CHECK (mode IN ('renewal', 'grandfather', 'move')),
  ADD CONSTRAINT plan_rollouts_move_from CHECK ((mode = 'move') = (from_version_id IS NOT NULL));
--> statement-breakpoint
-- What a business was told, and when, is kept: only how it ended can be written.
REVOKE UPDATE, DELETE, TRUNCATE ON scheduled_plan_changes FROM app_user;
--> statement-breakpoint
GRANT UPDATE (status, settled_at) ON scheduled_plan_changes TO app_user;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON plan_rollouts FROM app_user;
--> statement-breakpoint
CREATE TRIGGER plan_rollouts_append_only BEFORE UPDATE OR DELETE ON plan_rollouts
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER plan_rollouts_no_truncate BEFORE TRUNCATE ON plan_rollouts
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- ADM-05 (ADR 0033): the console adds versions and never changes one. A plan has a name, a place and a status.
GRANT INSERT ON plans, plan_versions, plan_version_features, plan_version_limits, coupons TO app_console;
--> statement-breakpoint
GRANT UPDATE (name, display_order, status) ON plans TO app_console;
--> statement-breakpoint
GRANT UPDATE (active) ON coupons TO app_console;
--> statement-breakpoint
GRANT SELECT, INSERT ON plan_rollouts TO app_console;
--> statement-breakpoint
-- So that the worker looks at the businesses a change is about right away.
GRANT SELECT (tenant_id), UPDATE (next_at) ON billing_schedule TO app_console;
--> statement-breakpoint
ALTER TABLE plans ADD CONSTRAINT plans_status_known CHECK (status IN ('draft', 'active', 'retired'));
--> statement-breakpoint
ALTER TABLE plan_versions ADD CONSTRAINT plan_versions_price CHECK (price_per_station_kobo >= 0);
--> statement-breakpoint
SELECT app_private.console_may_read('scheduled_plan_changes', 'tenant_id', 'rollout_seq', 'to_version_id', 'status', 'applies_from');
--> statement-breakpoint
-- The day of the month it renews on: the preview names the day a change reaches a business.
SELECT app_private.console_may_read('subscriptions', 'anchor_day');
