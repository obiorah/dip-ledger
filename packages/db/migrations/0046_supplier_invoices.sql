CREATE TABLE "supplier_invoice_receipts" (
	"tenant_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"station_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"amount_kobo" bigint NOT NULL,
	CONSTRAINT "supplier_invoice_receipts_pkey" PRIMARY KEY("tenant_id","invoice_id","receipt_id")
);
--> statement-breakpoint
CREATE TABLE "supplier_invoice_voids" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"voided_by" uuid NOT NULL,
	"voided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_invoice_voids_invoice_key" UNIQUE("tenant_id","invoice_id")
);
--> statement-breakpoint
CREATE TABLE "supplier_invoices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"invoice_no" text NOT NULL,
	"invoice_date" date NOT NULL,
	"due_on" date NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_invoices_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "supplier_invoices_supplier_id_key" UNIQUE("tenant_id","supplier_id","id")
);
--> statement-breakpoint
CREATE TABLE "supplier_payment_allocations" (
	"tenant_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"amount_kobo" bigint NOT NULL,
	CONSTRAINT "supplier_payment_allocations_pkey" PRIMARY KEY("tenant_id","payment_id","invoice_id")
);
--> statement-breakpoint
CREATE TABLE "supplier_payment_reversals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"reversed_by" uuid NOT NULL,
	"reversed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_payment_reversals_payment_key" UNIQUE("tenant_id","payment_id")
);
--> statement-breakpoint
CREATE TABLE "supplier_payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"method" text NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"reference" text,
	"note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_payments_supplier_id_key" UNIQUE("tenant_id","supplier_id","id"),
	CONSTRAINT "supplier_payments_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "supplier_invoice_receipts" ADD CONSTRAINT "supplier_invoice_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoice_receipts" ADD CONSTRAINT "supplier_invoice_receipts_invoice_fk" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."supplier_invoices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoice_receipts" ADD CONSTRAINT "supplier_invoice_receipts_receipt_fk" FOREIGN KEY ("tenant_id","station_id","receipt_id") REFERENCES "public"."goods_receipts"("tenant_id","station_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoice_voids" ADD CONSTRAINT "supplier_invoice_voids_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoice_voids" ADD CONSTRAINT "supplier_invoice_voids_invoice_fk" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."supplier_invoices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_payment_fk" FOREIGN KEY ("tenant_id","supplier_id","payment_id") REFERENCES "public"."supplier_payments"("tenant_id","supplier_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_invoice_fk" FOREIGN KEY ("tenant_id","supplier_id","invoice_id") REFERENCES "public"."supplier_invoices"("tenant_id","supplier_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_reversals" ADD CONSTRAINT "supplier_payment_reversals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_reversals" ADD CONSTRAINT "supplier_payment_reversals_payment_fk" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."supplier_payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_invoice_receipts_receipt_idx" ON "supplier_invoice_receipts" USING btree ("tenant_id","receipt_id");--> statement-breakpoint
CREATE INDEX "supplier_invoices_supplier_idx" ON "supplier_invoices" USING btree ("tenant_id","supplier_id");--> statement-breakpoint
CREATE INDEX "supplier_payment_allocations_invoice_idx" ON "supplier_payment_allocations" USING btree ("tenant_id","invoice_id");--> statement-breakpoint
CREATE INDEX "supplier_payments_supplier_idx" ON "supplier_payments" USING btree ("tenant_id","supplier_id");--> statement-breakpoint
-- INV-12: supplier invoices, from posted receipts, and payments split over them. Every row is kept as
-- written: a wrong invoice is voided and a wrong payment reversed, each in a table of its own. One-way, like
-- every migration here. To undo by hand: drop the triggers and the six tables.
ALTER TABLE supplier_invoices ADD CONSTRAINT supplier_invoices_check CHECK (
  amount_kobo > 0 AND due_on >= invoice_date AND length(btrim(invoice_no)) > 0);
--> statement-breakpoint
ALTER TABLE supplier_invoice_receipts ADD CONSTRAINT supplier_invoice_receipts_check CHECK (
  amount_kobo >= 0);
--> statement-breakpoint
ALTER TABLE supplier_invoice_voids ADD CONSTRAINT supplier_invoice_voids_check CHECK (
  length(btrim(reason)) > 0);
--> statement-breakpoint
ALTER TABLE supplier_payments ADD CONSTRAINT supplier_payments_check CHECK (
  amount_kobo > 0 AND method IN ('bank', 'cash', 'transfer'));
--> statement-breakpoint
ALTER TABLE supplier_payment_allocations ADD CONSTRAINT supplier_payment_allocations_check CHECK (
  amount_kobo > 0);
--> statement-breakpoint
ALTER TABLE supplier_payment_reversals ADD CONSTRAINT supplier_payment_reversals_check CHECK (
  length(btrim(reason)) > 0);
--> statement-breakpoint
-- Tenant data under RLS, written once and never changed.
SELECT app_private.enable_tenant_rls('supplier_invoices');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('supplier_invoice_receipts');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('supplier_invoice_voids');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('supplier_payments');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('supplier_payment_allocations');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('supplier_payment_reversals');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON supplier_invoices FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON supplier_invoice_receipts FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON supplier_invoice_voids FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON supplier_payments FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON supplier_payment_allocations FROM app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON supplier_payment_reversals FROM app_user;
--> statement-breakpoint
CREATE TRIGGER supplier_invoices_append_only BEFORE UPDATE OR DELETE ON supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_invoice_receipts_append_only BEFORE UPDATE OR DELETE ON supplier_invoice_receipts
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_invoice_voids_append_only BEFORE UPDATE OR DELETE ON supplier_invoice_voids
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_payments_append_only BEFORE UPDATE OR DELETE ON supplier_payments
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_payment_allocations_append_only BEFORE UPDATE OR DELETE ON supplier_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_payment_reversals_append_only BEFORE UPDATE OR DELETE ON supplier_payment_reversals
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_invoices_no_truncate BEFORE TRUNCATE ON supplier_invoices
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_invoice_receipts_no_truncate BEFORE TRUNCATE ON supplier_invoice_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_invoice_voids_no_truncate BEFORE TRUNCATE ON supplier_invoice_voids
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_payments_no_truncate BEFORE TRUNCATE ON supplier_payments
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_payment_allocations_no_truncate BEFORE TRUNCATE ON supplier_payment_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_payment_reversals_no_truncate BEFORE TRUNCATE ON supplier_payment_reversals
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
