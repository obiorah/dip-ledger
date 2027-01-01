CREATE TABLE "bank_match_undos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"match_id" uuid NOT NULL,
	"trading_day" date NOT NULL,
	"undone_by" uuid NOT NULL,
	"undone_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_match_undos_match_key" UNIQUE("tenant_id","match_id")
);
--> statement-breakpoint
CREATE TABLE "bank_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"record_kind" text NOT NULL,
	"record_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"trading_day" date NOT NULL,
	"matched_by" uuid NOT NULL,
	"matched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_matches_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "bank_statement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"statement_id" uuid NOT NULL,
	"file_row" integer NOT NULL,
	"line_day" date NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"narration" text NOT NULL,
	"reference" text,
	CONSTRAINT "bank_statement_lines_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "bank_statement_reversals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"statement_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"trading_day" date NOT NULL,
	"reversed_by" uuid NOT NULL,
	"reversed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_statement_reversals_statement_key" UNIQUE("tenant_id","statement_id")
);
--> statement-breakpoint
CREATE TABLE "bank_statements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"lines_in_file" integer NOT NULL,
	"lines_added" integer NOT NULL,
	"trading_day" date NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_statements_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "statement_layout" jsonb;--> statement-breakpoint
ALTER TABLE "bank_match_undos" ADD CONSTRAINT "bank_match_undos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_match_undos" ADD CONSTRAINT "bank_match_undos_match_fk" FOREIGN KEY ("tenant_id","match_id") REFERENCES "public"."bank_matches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_line_fk" FOREIGN KEY ("tenant_id","line_id") REFERENCES "public"."bank_statement_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_statement_fk" FOREIGN KEY ("tenant_id","statement_id") REFERENCES "public"."bank_statements"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_reversals" ADD CONSTRAINT "bank_statement_reversals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_reversals" ADD CONSTRAINT "bank_statement_reversals_statement_fk" FOREIGN KEY ("tenant_id","statement_id") REFERENCES "public"."bank_statements"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_account_fk" FOREIGN KEY ("tenant_id","bank_account_id") REFERENCES "public"."bank_accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_matches_line_idx" ON "bank_matches" USING btree ("tenant_id","line_id");--> statement-breakpoint
CREATE INDEX "bank_matches_record_idx" ON "bank_matches" USING btree ("tenant_id","record_id");--> statement-breakpoint
CREATE INDEX "bank_statement_lines_account_day_idx" ON "bank_statement_lines" USING btree ("tenant_id","bank_account_id","line_day");--> statement-breakpoint
CREATE INDEX "bank_statement_lines_day_idx" ON "bank_statement_lines" USING btree ("tenant_id","line_day");--> statement-breakpoint
CREATE INDEX "bank_statement_lines_statement_idx" ON "bank_statement_lines" USING btree ("tenant_id","statement_id");--> statement-breakpoint
CREATE INDEX "bank_statements_account_idx" ON "bank_statements" USING btree ("tenant_id","bank_account_id","from_day");
--> statement-breakpoint
-- RPT-09 (ADR 0026): bank statements, their lines and the matches with recorded transfers. All append-only: a wrong one
-- has a row that takes it back. Reversible while empty: drop the five tables and bank_accounts.statement_layout.
ALTER TABLE bank_statements ADD CONSTRAINT bank_statements_check CHECK (
  from_day <= to_day AND lines_in_file > 0 AND lines_added >= 0 AND lines_added <= lines_in_file);
--> statement-breakpoint
ALTER TABLE bank_statement_lines ADD CONSTRAINT bank_statement_lines_check CHECK (amount_kobo <> 0);
--> statement-breakpoint
ALTER TABLE bank_statement_reversals ADD CONSTRAINT bank_statement_reversals_check CHECK (length(btrim(reason)) > 0);
--> statement-breakpoint
ALTER TABLE bank_matches ADD CONSTRAINT bank_matches_check CHECK (
  amount_kobo > 0 AND record_kind IN ('fuel_sale', 'shop_payment', 'shift_total'));
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('bank_statements');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('bank_statement_lines');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('bank_statement_reversals');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('bank_matches');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('bank_match_undos');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON bank_statements, bank_statement_lines, bank_statement_reversals,
  bank_matches, bank_match_undos FROM app_user;
--> statement-breakpoint
CREATE TRIGGER bank_statements_append_only BEFORE UPDATE OR DELETE ON bank_statements
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER bank_statements_no_truncate BEFORE TRUNCATE ON bank_statements
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER bank_statement_lines_append_only BEFORE UPDATE OR DELETE ON bank_statement_lines
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER bank_statement_lines_no_truncate BEFORE TRUNCATE ON bank_statement_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER bank_statement_reversals_append_only BEFORE UPDATE OR DELETE ON bank_statement_reversals
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER bank_statement_reversals_no_truncate BEFORE TRUNCATE ON bank_statement_reversals
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER bank_matches_append_only BEFORE UPDATE OR DELETE ON bank_matches
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER bank_matches_no_truncate BEFORE TRUNCATE ON bank_matches
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER bank_match_undos_append_only BEFORE UPDATE OR DELETE ON bank_match_undos
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER bank_match_undos_no_truncate BEFORE TRUNCATE ON bank_match_undos
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
