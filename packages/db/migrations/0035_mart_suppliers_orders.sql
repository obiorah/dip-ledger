CREATE TABLE "purchase_order_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"email" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchase_order_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"unit_id" uuid,
	"unit_name" text NOT NULL,
	"factor_milli" bigint NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"unit_cost_kobo" bigint NOT NULL,
	CONSTRAINT "purchase_order_lines_line_key" UNIQUE("tenant_id","order_id","line_no")
);
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"order_no" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"expected_on" date,
	"note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	CONSTRAINT "purchase_orders_order_no_key" UNIQUE("tenant_id","order_no"),
	CONSTRAINT "purchase_orders_tenant_id_station_id_id_key" UNIQUE("tenant_id","station_id","id")
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"contact_name" text,
	"phone" text,
	"email" text,
	"address" text,
	"payment_terms_days" integer DEFAULT 0 NOT NULL,
	"bank_name" text,
	"bank_account_number" text,
	"bank_account_name" text,
	"archived_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "purchase_order_emails" ADD CONSTRAINT "purchase_order_emails_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_emails" ADD CONSTRAINT "purchase_order_emails_order_fk" FOREIGN KEY ("tenant_id","station_id","order_id") REFERENCES "public"."purchase_orders"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_order_fk" FOREIGN KEY ("tenant_id","station_id","order_id") REFERENCES "public"."purchase_orders"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_unit_fk" FOREIGN KEY ("tenant_id","product_id","unit_id") REFERENCES "public"."product_units"("tenant_id","product_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_station_fk" FOREIGN KEY ("tenant_id","station_id") REFERENCES "public"."stations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_order_emails_status_idx" ON "purchase_order_emails" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "purchase_orders_station_status_idx" ON "purchase_orders" USING btree ("tenant_id","station_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_name_key" ON "suppliers" USING btree ("tenant_id",lower("name")) WHERE "suppliers"."archived_at" IS NULL;
--> statement-breakpoint

-- INV-02, INV-11: tenant isolation (hard rule 2).
SELECT app_private.enable_tenant_rls('suppliers');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('purchase_orders');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('purchase_order_lines');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('purchase_order_emails');
--> statement-breakpoint

-- Hard rule 4: nothing here is ever deleted. A supplier changes its details and may be archived (every
-- change audited, bank details with old and new values); an order moves its status, when it was sent and
-- cancelled; an email records how it went out. Order lines never change: an order is cancelled and made again.
REVOKE UPDATE, DELETE, TRUNCATE ON suppliers, purchase_orders, purchase_order_lines, purchase_order_emails FROM app_user;
--> statement-breakpoint
GRANT UPDATE (name, contact_name, phone, email, address, payment_terms_days, bank_name, bank_account_number,
  bank_account_name, archived_at, updated_at) ON suppliers TO app_user;
--> statement-breakpoint
GRANT UPDATE (status, sent_at, sent_by, cancelled_at, cancelled_by, cancel_reason) ON purchase_orders TO app_user;
--> statement-breakpoint
GRANT UPDATE (status, attempts, last_error, sent_at) ON purchase_order_emails TO app_user;
--> statement-breakpoint
CREATE TRIGGER suppliers_no_delete BEFORE DELETE ON suppliers
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER purchase_orders_no_delete BEFORE DELETE ON purchase_orders
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER purchase_order_emails_no_delete BEFORE DELETE ON purchase_order_emails
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER purchase_order_lines_append_only BEFORE UPDATE OR DELETE ON purchase_order_lines
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER suppliers_no_truncate BEFORE TRUNCATE ON suppliers
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER purchase_orders_no_truncate BEFORE TRUNCATE ON purchase_orders
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER purchase_order_lines_no_truncate BEFORE TRUNCATE ON purchase_order_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER purchase_order_emails_no_truncate BEFORE TRUNCATE ON purchase_order_emails
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
