CREATE TABLE "bank_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"bank_name" text NOT NULL,
	"name" text NOT NULL,
	"last_digits" text,
	"archived_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_accounts_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "lodgement_days" (
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"lodgement_id" uuid NOT NULL,
	"covered_day" date NOT NULL,
	"amount_kobo" bigint NOT NULL,
	CONSTRAINT "lodgement_days_pkey" PRIMARY KEY("tenant_id","lodgement_id","covered_day")
);
--> statement-breakpoint
CREATE TABLE "lodgement_reversals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"lodgement_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"trading_day" date NOT NULL,
	"reversed_by" uuid NOT NULL,
	"reversed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lodgement_reversals_lodgement_key" UNIQUE("tenant_id","lodgement_id")
);
--> statement-breakpoint
CREATE TABLE "lodgements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"reference" text NOT NULL,
	"lodged_on" date NOT NULL,
	"note" text,
	"trading_day" date NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lodgements_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lodgement_days" ADD CONSTRAINT "lodgement_days_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lodgement_days" ADD CONSTRAINT "lodgement_days_lodgement_fk" FOREIGN KEY ("tenant_id","station_id","lodgement_id") REFERENCES "public"."lodgements"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lodgement_reversals" ADD CONSTRAINT "lodgement_reversals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lodgement_reversals" ADD CONSTRAINT "lodgement_reversals_lodgement_fk" FOREIGN KEY ("tenant_id","station_id","lodgement_id") REFERENCES "public"."lodgements"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lodgements" ADD CONSTRAINT "lodgements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lodgements" ADD CONSTRAINT "lodgements_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lodgements" ADD CONSTRAINT "lodgements_bank_account_fk" FOREIGN KEY ("tenant_id","bank_account_id") REFERENCES "public"."bank_accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_accounts_name_key" ON "bank_accounts" USING btree ("tenant_id",lower("bank_name"),lower("name")) WHERE "bank_accounts"."archived_at" IS NULL;--> statement-breakpoint
CREATE INDEX "lodgement_days_day_idx" ON "lodgement_days" USING btree ("tenant_id","station_id","covered_day");--> statement-breakpoint
CREATE INDEX "lodgements_station_day_idx" ON "lodgements" USING btree ("tenant_id","station_id","lodged_on");
--> statement-breakpoint
-- RPT-09 (ADR 0025): bank accounts and lodgements. New tables only, and one more kind of document. Reversible while
-- they are empty: drop the four tables and add 0043's documents_check again.
ALTER TABLE bank_accounts ADD CONSTRAINT bank_accounts_check CHECK (
  length(btrim(bank_name)) > 0 AND length(btrim(name)) > 0 AND last_digits ~ '^[0-9]{4}$');
--> statement-breakpoint
ALTER TABLE lodgements ADD CONSTRAINT lodgements_check CHECK (
  amount_kobo > 0 AND length(btrim(reference)) > 0);
--> statement-breakpoint
ALTER TABLE lodgement_days ADD CONSTRAINT lodgement_days_check CHECK (amount_kobo >= 0);
--> statement-breakpoint
ALTER TABLE lodgement_reversals ADD CONSTRAINT lodgement_reversals_check CHECK (length(btrim(reason)) > 0);
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('bank_accounts');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('lodgements');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('lodgement_days');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('lodgement_reversals');
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON bank_accounts FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON lodgements, lodgement_days, lodgement_reversals FROM app_user;
--> statement-breakpoint
CREATE TRIGGER lodgements_append_only BEFORE UPDATE OR DELETE ON lodgements
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER lodgements_no_truncate BEFORE TRUNCATE ON lodgements
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER lodgement_days_append_only BEFORE UPDATE OR DELETE ON lodgement_days
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER lodgement_days_no_truncate BEFORE TRUNCATE ON lodgement_days
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER lodgement_reversals_append_only BEFORE UPDATE OR DELETE ON lodgement_reversals
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER lodgement_reversals_no_truncate BEFORE TRUNCATE ON lodgement_reversals
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
ALTER TABLE documents DROP CONSTRAINT documents_check;
--> statement-breakpoint
ALTER TABLE documents ADD CONSTRAINT documents_check CHECK (
  ((doc_type = 'meter_photo' AND entity_type = 'shift' AND nozzle_id IS NOT NULL)
    OR (doc_type = 'terminal_summary' AND entity_type = 'terminal_total' AND nozzle_id IS NULL)
    OR (doc_type = 'dip_photo' AND entity_type = 'dip' AND nozzle_id IS NULL)
    OR (doc_type = 'expense_receipt' AND entity_type = 'expense' AND nozzle_id IS NULL)
    OR (doc_type = 'write_off_photo' AND entity_type = 'write_off' AND nozzle_id IS NULL)
    OR (doc_type = 'lodgement_slip' AND entity_type = 'lodgement' AND nozzle_id IS NULL))
  AND content_type = 'image/jpeg' AND size_bytes > 0 AND object_path LIKE 'documents/%');
