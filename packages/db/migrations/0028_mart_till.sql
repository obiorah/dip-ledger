CREATE TABLE "mart_return_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"till_session_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"sale_line_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"base_quantity_milli" bigint NOT NULL,
	"refund_kobo" bigint NOT NULL,
	"vat_kobo" bigint NOT NULL,
	"condition" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mart_returns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"till_session_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"refund_method" text NOT NULL,
	"refund_kobo" bigint NOT NULL,
	"vat_kobo" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"approved_by" uuid,
	"returned_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"device_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mart_returns_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
CREATE TABLE "mart_sale_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"till_session_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"unit_id" uuid,
	"unit_name" text NOT NULL,
	"factor_milli" bigint NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"base_quantity_milli" bigint NOT NULL,
	"unit_price_kobo" bigint NOT NULL,
	"price_source" text NOT NULL,
	"customer_id" uuid,
	"gross_kobo" bigint NOT NULL,
	"line_discount_kobo" bigint NOT NULL,
	"sale_discount_kobo" bigint NOT NULL,
	"net_kobo" bigint NOT NULL,
	"vat_status" text NOT NULL,
	"vat_rate_bp" integer NOT NULL,
	"vat_kobo" bigint NOT NULL,
	"promotion_id" uuid,
	"fuel_sale_id" uuid,
	"price_in_force_kobo" bigint,
	CONSTRAINT "mart_sale_lines_line_key" UNIQUE("tenant_id","sale_id","line_no"),
	CONSTRAINT "mart_sale_lines_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","sale_id","id")
);
--> statement-breakpoint
CREATE TABLE "mart_sale_payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"till_session_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"method" text NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"tendered_kobo" bigint,
	"change_kobo" bigint,
	"reference" text
);
--> statement-breakpoint
CREATE TABLE "mart_sale_voids" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"till_session_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"created_by" uuid NOT NULL,
	"approved_by" uuid,
	"voided_at" timestamp with time zone NOT NULL,
	"device_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mart_sale_voids_sale_key" UNIQUE("tenant_id","sale_id")
);
--> statement-breakpoint
CREATE TABLE "mart_sales" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"till_session_id" uuid NOT NULL,
	"receipt_no" text NOT NULL,
	"receipt_seq" integer NOT NULL,
	"customer_id" uuid,
	"gross_kobo" bigint NOT NULL,
	"discount_kobo" bigint NOT NULL,
	"total_kobo" bigint NOT NULL,
	"vat_kobo" bigint NOT NULL,
	"sale_discount_kobo" bigint DEFAULT 0 NOT NULL,
	"approved_by" uuid,
	"sold_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mart_sales_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id"),
	CONSTRAINT "mart_sales_receipt_no_key" UNIQUE("tenant_id","receipt_no"),
	CONSTRAINT "mart_sales_device_seq_key" UNIQUE("tenant_id","device_id","receipt_seq")
);
--> statement-breakpoint
CREATE TABLE "promotions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"product_id" uuid,
	"buy_quantity_milli" bigint,
	"free_product_id" uuid NOT NULL,
	"free_quantity_milli" bigint NOT NULL,
	"min_fuel_kobo" bigint,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "quick_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"page" integer NOT NULL,
	"position" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"unit_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quick_keys_place_key" UNIQUE("tenant_id","station_id","page","position")
);
--> statement-breakpoint
CREATE TABLE "receipt_emails" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"email" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"requested_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"entry_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_ledger_source_key" UNIQUE("tenant_id","entry_type","source_id")
);
--> statement-breakpoint
CREATE TABLE "till_closings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"till_session_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"cash_sales_kobo" bigint NOT NULL,
	"cash_refunds_kobo" bigint NOT NULL,
	"petty_cash_kobo" bigint NOT NULL,
	"opening_float_kobo" bigint NOT NULL,
	"card_kobo" bigint NOT NULL,
	"transfer_kobo" bigint NOT NULL,
	"expected_cash_kobo" bigint NOT NULL,
	"declared_cash_kobo" bigint NOT NULL,
	"cash_count" jsonb,
	"variance_kobo" bigint NOT NULL,
	"band" text NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "till_closings_attempt_key" UNIQUE("tenant_id","till_session_id","attempt"),
	CONSTRAINT "till_closings_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","till_session_id","id")
);
--> statement-breakpoint
CREATE TABLE "till_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"till_session_id" uuid NOT NULL,
	"closing_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"comment" text NOT NULL,
	"decided_by" uuid NOT NULL,
	"decided_by_name" text,
	"decided_at" timestamp with time zone NOT NULL,
	"device_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "till_decisions_closing_key" UNIQUE("tenant_id","closing_id")
);
--> statement-breakpoint
CREATE TABLE "till_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"cashier_id" uuid NOT NULL,
	"cashier_name" text,
	"opening_float_kobo" bigint NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"trading_day" date NOT NULL,
	"created_by" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"off_device_at" timestamp with time zone,
	CONSTRAINT "till_sessions_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
CREATE TABLE "vat_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rate_bp" integer NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vat_rates_effective_at_key" UNIQUE("effective_at")
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "till_opening_float_kobo" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "till_variance_tier1_kobo" bigint DEFAULT 100000 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "till_variance_tier2_kobo" bigint DEFAULT 1000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "cashier_discount_limit_bp" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "cashier_return_limit_kobo" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "code" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "forecourt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mart_return_lines" ADD CONSTRAINT "mart_return_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_return_lines" ADD CONSTRAINT "mart_return_lines_return_fk" FOREIGN KEY ("tenant_id","station_id","return_id") REFERENCES "public"."mart_returns"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_return_lines" ADD CONSTRAINT "mart_return_lines_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_returns" ADD CONSTRAINT "mart_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_returns" ADD CONSTRAINT "mart_returns_till_fk" FOREIGN KEY ("tenant_id","station_id","till_session_id") REFERENCES "public"."till_sessions"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sale_lines" ADD CONSTRAINT "mart_sale_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sale_lines" ADD CONSTRAINT "mart_sale_lines_sale_fk" FOREIGN KEY ("tenant_id","station_id","sale_id") REFERENCES "public"."mart_sales"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sale_lines" ADD CONSTRAINT "mart_sale_lines_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sale_lines" ADD CONSTRAINT "mart_sale_lines_unit_fk" FOREIGN KEY ("tenant_id","product_id","unit_id") REFERENCES "public"."product_units"("tenant_id","product_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sale_payments" ADD CONSTRAINT "mart_sale_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sale_payments" ADD CONSTRAINT "mart_sale_payments_sale_fk" FOREIGN KEY ("tenant_id","station_id","sale_id") REFERENCES "public"."mart_sales"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sale_voids" ADD CONSTRAINT "mart_sale_voids_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sale_voids" ADD CONSTRAINT "mart_sale_voids_sale_fk" FOREIGN KEY ("tenant_id","station_id","sale_id") REFERENCES "public"."mart_sales"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sale_voids" ADD CONSTRAINT "mart_sale_voids_till_fk" FOREIGN KEY ("tenant_id","station_id","till_session_id") REFERENCES "public"."till_sessions"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sales" ADD CONSTRAINT "mart_sales_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mart_sales" ADD CONSTRAINT "mart_sales_till_fk" FOREIGN KEY ("tenant_id","station_id","till_session_id") REFERENCES "public"."till_sessions"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_free_product_fk" FOREIGN KEY ("tenant_id","free_product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_keys" ADD CONSTRAINT "quick_keys_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_keys" ADD CONSTRAINT "quick_keys_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_keys" ADD CONSTRAINT "quick_keys_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_keys" ADD CONSTRAINT "quick_keys_unit_fk" FOREIGN KEY ("tenant_id","product_id","unit_id") REFERENCES "public"."product_units"("tenant_id","product_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_emails" ADD CONSTRAINT "receipt_emails_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_emails" ADD CONSTRAINT "receipt_emails_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_closings" ADD CONSTRAINT "till_closings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_closings" ADD CONSTRAINT "till_closings_till_fk" FOREIGN KEY ("tenant_id","station_id","till_session_id") REFERENCES "public"."till_sessions"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_decisions" ADD CONSTRAINT "till_decisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_decisions" ADD CONSTRAINT "till_decisions_closing_fk" FOREIGN KEY ("tenant_id","station_id","till_session_id","closing_id") REFERENCES "public"."till_closings"("tenant_id","station_id","till_session_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_sessions" ADD CONSTRAINT "till_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_sessions" ADD CONSTRAINT "till_sessions_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_sessions" ADD CONSTRAINT "till_sessions_cashier_fk" FOREIGN KEY ("tenant_id","cashier_id") REFERENCES "public"."memberships"("tenant_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mart_return_lines_sale_line_idx" ON "mart_return_lines" USING btree ("tenant_id","sale_line_id");--> statement-breakpoint
CREATE INDEX "mart_returns_sale_idx" ON "mart_returns" USING btree ("tenant_id","sale_id");--> statement-breakpoint
CREATE INDEX "mart_returns_till_idx" ON "mart_returns" USING btree ("tenant_id","till_session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mart_sale_lines_fuel_sale_key" ON "mart_sale_lines" USING btree ("tenant_id","fuel_sale_id") WHERE "mart_sale_lines"."fuel_sale_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mart_sale_lines_product_idx" ON "mart_sale_lines" USING btree ("tenant_id","product_id");--> statement-breakpoint
CREATE INDEX "mart_sale_payments_sale_idx" ON "mart_sale_payments" USING btree ("tenant_id","sale_id");--> statement-breakpoint
CREATE INDEX "mart_sales_till_idx" ON "mart_sales" USING btree ("tenant_id","till_session_id");--> statement-breakpoint
CREATE INDEX "mart_sales_station_day_idx" ON "mart_sales" USING btree ("tenant_id","station_id","trading_day");--> statement-breakpoint
CREATE INDEX "receipt_emails_status_idx" ON "receipt_emails" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "stock_ledger_item_idx" ON "stock_ledger" USING btree ("tenant_id","station_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "till_sessions_one_open_key" ON "till_sessions" USING btree ("tenant_id","cashier_id","device_id") WHERE "till_sessions"."status" <> 'closed';--> statement-breakpoint
CREATE INDEX "till_sessions_station_day_idx" ON "till_sessions" USING btree ("tenant_id","station_id","trading_day");--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_code_key" UNIQUE("tenant_id","code");--> statement-breakpoint

-- Hand-written below. One-way: it numbers existing devices (POS-08). Reversible apart from that by
-- dropping the new tables and columns.

-- BR-MRT-06, assumption A5: VAT is platform data. app_user may only read it; a new rate is a new row.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON vat_rates FROM app_user;
--> statement-breakpoint
ALTER TABLE vat_rates ADD CONSTRAINT vat_rates_rate_check CHECK (rate_bp >= 0 AND rate_bp <= 10000);
--> statement-breakpoint
CREATE TRIGGER vat_rates_append_only BEFORE UPDATE OR DELETE ON vat_rates
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER vat_rates_no_truncate BEFORE TRUNCATE ON vat_rates
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- Nigeria's 7.5% since 1 February 2020 (Finance Act 2019).
INSERT INTO vat_rates (rate_bp, effective_at, reason)
  VALUES (750, '2020-01-31T23:00:00Z', 'Finance Act 2019: 7.5% from 1 February 2020');
--> statement-breakpoint

-- POS-08: a short device code, unique in the business, for existing devices too, in the order they were
-- registered. A device registered again is a new row, so it gets a new code.
CREATE FUNCTION app_private.assign_device_code() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.code IS DISTINCT FROM OLD.code THEN
      RAISE EXCEPTION 'A device code never changes' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('device_code:' || NEW.tenant_id::text));
  SELECT coalesce(max(code), 0) + 1 INTO NEW.code FROM devices WHERE tenant_id = NEW.tenant_id;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
-- Migrations run as app_owner, which FORCE ROW LEVEL SECURITY filters like any other role, so the
-- numbering would see no device and SET NOT NULL would fail on a database that has devices. The owner
-- lifts FORCE for this one statement and puts it back before the transaction commits; no other
-- session can see the gap, as ALTER TABLE holds the table's lock until then.
ALTER TABLE devices NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
WITH numbered AS (
  SELECT id, row_number() OVER (PARTITION BY tenant_id ORDER BY created_at, id) AS code FROM devices
)
UPDATE devices SET code = numbered.code FROM numbered WHERE devices.id = numbered.id;
--> statement-breakpoint
ALTER TABLE devices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE devices ALTER COLUMN code SET NOT NULL;
--> statement-breakpoint
-- The code is the database's: whatever an insert gives is replaced, and an update may not change it.
CREATE TRIGGER devices_code BEFORE INSERT OR UPDATE OF code ON devices
  FOR EACH ROW EXECUTE FUNCTION app_private.assign_device_code();
--> statement-breakpoint

ALTER TABLE tenants ADD CONSTRAINT tenants_till_settings_check CHECK (
  till_opening_float_kobo >= 0
  AND till_variance_tier1_kobo >= 0 AND till_variance_tier2_kobo >= till_variance_tier1_kobo
  AND cashier_discount_limit_bp BETWEEN 0 AND 10000
  AND cashier_return_limit_kobo >= 0);
--> statement-breakpoint

ALTER TABLE till_sessions ADD CONSTRAINT till_sessions_check CHECK (
  status IN ('open', 'pending_approval', 'closed') AND opening_float_kobo >= 0);
--> statement-breakpoint
ALTER TABLE mart_sales ADD CONSTRAINT mart_sales_check CHECK (
  gross_kobo >= 0 AND discount_kobo >= 0 AND total_kobo = gross_kobo - discount_kobo
  AND vat_kobo >= 0 AND vat_kobo <= total_kobo AND sale_discount_kobo >= 0 AND receipt_seq >= 1);
--> statement-breakpoint
ALTER TABLE mart_sale_lines ADD CONSTRAINT mart_sale_lines_check CHECK (
  quantity_milli > 0 AND factor_milli > 0 AND base_quantity_milli > 0 AND unit_price_kobo >= 0
  AND price_source IN ('retail', 'customer_group', 'customer', 'quote', 'manual')
  AND line_discount_kobo >= 0 AND sale_discount_kobo >= 0
  AND net_kobo = gross_kobo - line_discount_kobo - sale_discount_kobo AND net_kobo >= 0
  AND vat_status IN ('standard', 'zero_rated', 'exempt')
  AND vat_rate_bp >= 0 AND (vat_status = 'standard' OR vat_rate_bp = 0)
  AND vat_kobo >= 0 AND vat_kobo <= net_kobo);
--> statement-breakpoint
ALTER TABLE mart_sale_payments ADD CONSTRAINT mart_sale_payments_check CHECK (
  method IN ('cash', 'card', 'transfer') AND amount_kobo > 0
  AND (method = 'cash' OR (tendered_kobo IS NULL AND change_kobo IS NULL))
  AND (tendered_kobo IS NULL OR change_kobo = tendered_kobo - amount_kobo));
--> statement-breakpoint
ALTER TABLE mart_sale_voids ADD CONSTRAINT mart_sale_voids_check CHECK (
  reason IN ('mistake', 'customer_left', 'payment_failed', 'other') AND (reason <> 'other' OR note IS NOT NULL));
--> statement-breakpoint
ALTER TABLE mart_returns ADD CONSTRAINT mart_returns_check CHECK (
  reason IN ('faulty', 'wrong_item', 'changed_mind', 'expired', 'other') AND (reason <> 'other' OR note IS NOT NULL)
  AND refund_method IN ('cash', 'card', 'transfer') AND refund_kobo >= 0 AND vat_kobo >= 0);
--> statement-breakpoint
ALTER TABLE mart_return_lines ADD CONSTRAINT mart_return_lines_check CHECK (
  quantity_milli > 0 AND base_quantity_milli > 0 AND refund_kobo >= 0 AND vat_kobo >= 0
  AND condition IN ('saleable', 'damaged'));
--> statement-breakpoint
ALTER TABLE till_closings ADD CONSTRAINT till_closings_check CHECK (
  attempt >= 1 AND declared_cash_kobo >= 0 AND band IN ('automatic', 'manager', 'owner')
  AND expected_cash_kobo = cash_sales_kobo - cash_refunds_kobo - petty_cash_kobo + opening_float_kobo
  AND variance_kobo = declared_cash_kobo - expected_cash_kobo);
--> statement-breakpoint
ALTER TABLE till_decisions ADD CONSTRAINT till_decisions_check CHECK (decision IN ('accept', 'recount'));
--> statement-breakpoint
ALTER TABLE stock_ledger ADD CONSTRAINT stock_ledger_check CHECK (
  quantity_milli <> 0 AND entry_type IN ('sale', 'sale_void', 'return'));
--> statement-breakpoint
ALTER TABLE quick_keys ADD CONSTRAINT quick_keys_check CHECK (page BETWEEN 1 AND 4 AND position BETWEEN 1 AND 12);
--> statement-breakpoint
ALTER TABLE promotions ADD CONSTRAINT promotions_check CHECK (
  kind IN ('buy_x_get_y', 'fuel_free_item') AND free_quantity_milli > 0 AND ends_at > starts_at
  AND (kind <> 'buy_x_get_y' OR (product_id IS NOT NULL AND buy_quantity_milli > 0 AND min_fuel_kobo IS NULL))
  AND (kind <> 'fuel_free_item' OR (product_id IS NULL AND buy_quantity_milli IS NULL AND min_fuel_kobo >= 0)));
--> statement-breakpoint
ALTER TABLE receipt_emails ADD CONSTRAINT receipt_emails_check CHECK (
  status IN ('pending', 'sent', 'failed') AND attempts >= 0);
--> statement-breakpoint
CREATE INDEX receipt_emails_sale_idx ON receipt_emails (tenant_id, sale_id);
--> statement-breakpoint

SELECT app_private.enable_tenant_rls('till_sessions');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('mart_sales');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('mart_sale_lines');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('mart_sale_payments');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('mart_sale_voids');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('mart_returns');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('mart_return_lines');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('till_closings');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('till_decisions');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('stock_ledger');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('quick_keys');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('promotions');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('receipt_emails');
--> statement-breakpoint

-- Hard rule 4: sales, their lines and payments, voids, returns, closings, decisions and the stock ledger
-- never change once written. A till moves only its status and when devices may let it go; a promotion
-- may be stopped; an email records how it went out. Quick keys are layout and may be replaced.
REVOKE UPDATE, DELETE, TRUNCATE ON till_sessions, mart_sales, mart_sale_lines, mart_sale_payments,
  mart_sale_voids, mart_returns, mart_return_lines, till_closings, till_decisions, stock_ledger,
  promotions, receipt_emails FROM app_user;
--> statement-breakpoint
GRANT UPDATE (status, off_device_at) ON till_sessions TO app_user;
--> statement-breakpoint
GRANT UPDATE (cancelled_at) ON promotions TO app_user;
--> statement-breakpoint
GRANT UPDATE (status, attempts, last_error, sent_at) ON receipt_emails TO app_user;
--> statement-breakpoint
CREATE TRIGGER till_sessions_no_delete BEFORE DELETE ON till_sessions
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER till_sessions_no_truncate BEFORE TRUNCATE ON till_sessions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_sales_append_only BEFORE UPDATE OR DELETE ON mart_sales
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_sales_no_truncate BEFORE TRUNCATE ON mart_sales
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_sale_lines_append_only BEFORE UPDATE OR DELETE ON mart_sale_lines
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_sale_lines_no_truncate BEFORE TRUNCATE ON mart_sale_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_sale_payments_append_only BEFORE UPDATE OR DELETE ON mart_sale_payments
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_sale_payments_no_truncate BEFORE TRUNCATE ON mart_sale_payments
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_sale_voids_append_only BEFORE UPDATE OR DELETE ON mart_sale_voids
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_sale_voids_no_truncate BEFORE TRUNCATE ON mart_sale_voids
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_returns_append_only BEFORE UPDATE OR DELETE ON mart_returns
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_returns_no_truncate BEFORE TRUNCATE ON mart_returns
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_return_lines_append_only BEFORE UPDATE OR DELETE ON mart_return_lines
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER mart_return_lines_no_truncate BEFORE TRUNCATE ON mart_return_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER till_closings_append_only BEFORE UPDATE OR DELETE ON till_closings
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER till_closings_no_truncate BEFORE TRUNCATE ON till_closings
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER till_decisions_append_only BEFORE UPDATE OR DELETE ON till_decisions
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER till_decisions_no_truncate BEFORE TRUNCATE ON till_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_ledger_append_only BEFORE UPDATE OR DELETE ON stock_ledger
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER stock_ledger_no_truncate BEFORE TRUNCATE ON stock_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER promotions_no_delete BEFORE DELETE ON promotions
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER promotions_no_truncate BEFORE TRUNCATE ON promotions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint

-- DEV-03: what the station app downloads. The stock ledger, VAT rates and emails stay on the server.
ALTER PUBLICATION powersync ADD TABLE till_sessions, mart_sales, mart_sale_lines, mart_sale_payments,
  mart_sale_voids, mart_returns, mart_return_lines, till_closings, till_decisions, quick_keys, promotions;
