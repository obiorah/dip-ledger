CREATE TABLE "supplier_invoice_charges" (
	"tenant_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"line_no" smallint NOT NULL,
	"kind" text NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"note" text NOT NULL,
	CONSTRAINT "supplier_invoice_charges_pkey" PRIMARY KEY("tenant_id","invoice_id","line_no")
);
--> statement-breakpoint
ALTER TABLE "supplier_invoice_charges" ADD CONSTRAINT "supplier_invoice_charges_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoice_charges" ADD CONSTRAINT "supplier_invoice_charges_invoice_fk" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."supplier_invoices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- INV-12 (ADR 0017): what a supplier's invoice has besides its receipts, kept as written. Reversible while no invoice
-- uses it: drop the table, and put "amount_kobo > 0" back in supplier_invoices_check.
ALTER TABLE supplier_invoice_charges ADD CONSTRAINT supplier_invoice_charges_check CHECK (
  amount_kobo > 0 AND line_no > 0 AND kind IN ('delivery', 'other', 'discount') AND length(btrim(note)) > 0);
--> statement-breakpoint
-- A discount of everything leaves an invoice of nothing; never one below it.
ALTER TABLE supplier_invoices DROP CONSTRAINT supplier_invoices_check;
--> statement-breakpoint
ALTER TABLE supplier_invoices ADD CONSTRAINT supplier_invoices_check CHECK (
  amount_kobo >= 0 AND due_on >= invoice_date AND length(btrim(invoice_no)) > 0);
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('supplier_invoice_charges');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON supplier_invoice_charges FROM app_user;
--> statement-breakpoint
CREATE TRIGGER supplier_invoice_charges_append_only BEFORE UPDATE OR DELETE ON supplier_invoice_charges
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER supplier_invoice_charges_no_truncate BEFORE TRUNCATE ON supplier_invoice_charges
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
