CREATE TABLE "expense_cash_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"expense_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"shift_id" uuid,
	"declaration_id" uuid,
	"till_session_id" uuid,
	"till_closing_id" uuid,
	"change_kobo" bigint NOT NULL,
	"expected_cash_kobo" bigint NOT NULL,
	"variance_kobo" bigint NOT NULL,
	"band" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expense_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"preset_key" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_categories_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "expense_categories_preset_key" UNIQUE("tenant_id","preset_key")
);
--> statement-breakpoint
CREATE TABLE "expense_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"expense_id" uuid NOT NULL,
	"step" integer NOT NULL,
	"decision" text NOT NULL,
	"reason" text,
	"decided_by" uuid NOT NULL,
	"decided_by_name" text,
	"decided_at" timestamp with time zone NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_decisions_step_key" UNIQUE("tenant_id","expense_id","step"),
	CONSTRAINT "expense_decisions_tenant_id_expense_id_id_key" UNIQUE("tenant_id","expense_id","id")
);
--> statement-breakpoint
CREATE TABLE "expense_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"auto_approve_limit_kobo" bigint NOT NULL,
	"approver_id" uuid,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"set_by" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"payee" text NOT NULL,
	"source" text NOT NULL,
	"shift_id" uuid,
	"till_session_id" uuid,
	"spent_on" date NOT NULL,
	"note" text,
	"made_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"limit_kobo" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"off_device_at" timestamp with time zone,
	CONSTRAINT "expenses_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
ALTER TABLE "shift_declarations" ADD COLUMN "petty_cash_kobo" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "expense_cash_changes" ADD CONSTRAINT "expense_cash_changes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_cash_changes" ADD CONSTRAINT "expense_cash_changes_expense_fk" FOREIGN KEY ("tenant_id","station_id","expense_id") REFERENCES "public"."expenses"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_cash_changes" ADD CONSTRAINT "expense_cash_changes_declaration_fk" FOREIGN KEY ("tenant_id","station_id","shift_id","declaration_id") REFERENCES "public"."shift_declarations"("tenant_id","station_id","shift_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_cash_changes" ADD CONSTRAINT "expense_cash_changes_decision_fk" FOREIGN KEY ("tenant_id","expense_id","decision_id") REFERENCES "public"."expense_decisions"("tenant_id","expense_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_cash_changes" ADD CONSTRAINT "expense_cash_changes_till_closing_fk" FOREIGN KEY ("tenant_id","station_id","till_session_id","till_closing_id") REFERENCES "public"."till_closings"("tenant_id","station_id","till_session_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_decisions" ADD CONSTRAINT "expense_decisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_decisions" ADD CONSTRAINT "expense_decisions_expense_fk" FOREIGN KEY ("tenant_id","station_id","expense_id") REFERENCES "public"."expenses"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_settings" ADD CONSTRAINT "expense_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_settings" ADD CONSTRAINT "expense_settings_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."expense_categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_shift_fk" FOREIGN KEY ("tenant_id","station_id","shift_id") REFERENCES "public"."shifts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_till_fk" FOREIGN KEY ("tenant_id","station_id","till_session_id") REFERENCES "public"."till_sessions"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expense_cash_changes_shift_idx" ON "expense_cash_changes" USING btree ("tenant_id","shift_id");--> statement-breakpoint
CREATE INDEX "expense_cash_changes_till_idx" ON "expense_cash_changes" USING btree ("tenant_id","till_session_id");--> statement-breakpoint
CREATE INDEX "expense_settings_station_idx" ON "expense_settings" USING btree ("tenant_id","station_id","effective_from");--> statement-breakpoint
CREATE INDEX "expenses_station_day_idx" ON "expenses" USING btree ("tenant_id","station_id","trading_day");--> statement-breakpoint
CREATE INDEX "expenses_shift_idx" ON "expenses" USING btree ("tenant_id","shift_id") WHERE "expenses"."shift_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "expenses_till_idx" ON "expenses" USING btree ("tenant_id","till_session_id") WHERE "expenses"."till_session_id" IS NOT NULL;
--> statement-breakpoint
-- EXP1-01: what the columns may hold. Shift cash names its shift, and till cash its till.
ALTER TABLE expenses ADD CONSTRAINT expenses_amount_check CHECK (amount_kobo > 0);
--> statement-breakpoint
ALTER TABLE expenses ADD CONSTRAINT expenses_source_check
  CHECK (source IN ('shift_cash', 'till_cash', 'bank_transfer', 'card'));
--> statement-breakpoint
ALTER TABLE expenses ADD CONSTRAINT expenses_session_check
  CHECK ((source <> 'shift_cash' OR shift_id IS NOT NULL) AND (source <> 'till_cash' OR till_session_id IS NOT NULL));
--> statement-breakpoint
ALTER TABLE expenses ADD CONSTRAINT expenses_limit_check CHECK (limit_kobo >= 0);
--> statement-breakpoint
ALTER TABLE expense_settings ADD CONSTRAINT expense_settings_limit_check CHECK (auto_approve_limit_kobo >= 0);
--> statement-breakpoint
ALTER TABLE expense_categories ADD CONSTRAINT expense_categories_kind_check
  CHECK (kind IN ('operational', 'administrative'));
--> statement-breakpoint
ALTER TABLE expense_decisions ADD CONSTRAINT expense_decisions_step_check
  CHECK ((step = 1 AND decision IN ('auto_approved', 'approved', 'self_approved', 'rejected', 'withdrawn'))
      OR (step = 2 AND decision = 'reversed' AND reason IS NOT NULL));
--> statement-breakpoint
ALTER TABLE expense_cash_changes ADD CONSTRAINT expense_cash_changes_count_check
  CHECK ((declaration_id IS NOT NULL) <> (till_closing_id IS NOT NULL));
--> statement-breakpoint
-- EXP1-01, TODO(PRD-GAP): the preset categories (CTO default, 28 Dec 2026), the same keys and names as
-- domain PRESET_EXPENSE_CATEGORIES. Every new business starts with them; the owner renames and archives.
CREATE FUNCTION app_private.add_preset_expense_categories() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  -- It runs as the role that made the business (app_user for a sign-up), which has no access to the
  -- app_private schema, so the list is written out here and in the backfill below rather than shared.
  INSERT INTO public.expense_categories (tenant_id, kind, name, preset_key)
  SELECT NEW.id, p.kind, p.name, p.key
    FROM (VALUES
      ('operational', 'Generator diesel', 'generator_diesel'),
      ('operational', 'Repairs and maintenance', 'repairs'),
      ('operational', 'Cleaning', 'cleaning'),
      ('operational', 'Security', 'security'),
      ('operational', 'Transport', 'transport'),
      ('operational', 'Utilities', 'utilities'),
      ('operational', 'Staff welfare', 'staff_welfare'),
      ('operational', 'Levies and permits', 'levies'),
      ('operational', 'Other operational', 'other_operational'),
      ('administrative', 'Office supplies', 'office_supplies'),
      ('administrative', 'Bank charges', 'bank_charges'),
      ('administrative', 'Professional fees', 'professional_fees'),
      ('administrative', 'Other administrative', 'other_administrative')
    ) AS p(kind, name, key);
  RETURN NULL;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER tenants_add_preset_expense_categories AFTER INSERT ON tenants
  FOR EACH ROW EXECUTE FUNCTION app_private.add_preset_expense_categories();
--> statement-breakpoint
-- Migrations run as app_owner, and tenants forces row-level security, so the existing businesses are read
-- with it lifted for this one statement, inside the migration's transaction.
ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO expense_categories (tenant_id, kind, name, preset_key)
SELECT t.id, p.kind, p.name, p.key
  FROM tenants t
  CROSS JOIN (VALUES
      ('operational', 'Generator diesel', 'generator_diesel'),
      ('operational', 'Repairs and maintenance', 'repairs'),
      ('operational', 'Cleaning', 'cleaning'),
      ('operational', 'Security', 'security'),
      ('operational', 'Transport', 'transport'),
      ('operational', 'Utilities', 'utilities'),
      ('operational', 'Staff welfare', 'staff_welfare'),
      ('operational', 'Levies and permits', 'levies'),
      ('operational', 'Other operational', 'other_operational'),
      ('administrative', 'Office supplies', 'office_supplies'),
      ('administrative', 'Bank charges', 'bank_charges'),
      ('administrative', 'Professional fees', 'professional_fees'),
      ('administrative', 'Other administrative', 'other_administrative')
    ) AS p(kind, name, key)
ON CONFLICT (tenant_id, preset_key) DO NOTHING;
--> statement-breakpoint
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('expense_categories');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('expense_settings');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('expenses');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('expense_decisions');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('expense_cash_changes');
--> statement-breakpoint
-- Hard rule 4: an expense, its decisions, the limits and the changes to expected cash never change once
-- written. `off_device_at` only says whether devices still download an expense. Categories are settings.
REVOKE UPDATE, DELETE, TRUNCATE ON expenses, expense_decisions, expense_settings, expense_cash_changes FROM app_user;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON expense_categories FROM app_user;
--> statement-breakpoint
GRANT UPDATE (off_device_at) ON expenses TO app_user;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['expense_decisions', 'expense_settings', 'expense_cash_changes']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change()', t || '_append_only', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['expenses', 'expense_categories']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change()', t || '_no_delete', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['expenses', 'expense_categories', 'expense_decisions', 'expense_settings',
    'expense_cash_changes']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change()', t || '_no_truncate', t);
  END LOOP;
END $$;
--> statement-breakpoint
-- EXP1-01 to EXP1-04: devices download categories, limits, and the station's expenses with their decisions.
ALTER PUBLICATION powersync ADD TABLE expense_categories, expense_settings, expenses, expense_decisions;
