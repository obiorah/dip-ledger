CREATE TABLE "billing_authorizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code_encrypted" text NOT NULL,
	"email" text NOT NULL,
	"channel" text NOT NULL,
	"brand" text,
	"last4" text,
	"exp_month" text,
	"exp_year" text,
	"bank" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "billing_authorizations_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "billing_bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"terms" jsonb NOT NULL,
	"lines" jsonb NOT NULL,
	"net_kobo" bigint NOT NULL,
	"vat_rate_bp" integer NOT NULL,
	"vat_kobo" bigint NOT NULL,
	"total_kobo" bigint NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_bills_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "billing_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"reference" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_events_key" UNIQUE("tenant_id","event_key")
);
--> statement-breakpoint
CREATE TABLE "billing_invoice_counter" (
	"id" integer PRIMARY KEY NOT NULL,
	"last_number" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" bigint NOT NULL,
	"bill_id" uuid NOT NULL,
	"payment_id" uuid,
	"seller" jsonb NOT NULL,
	"buyer" jsonb NOT NULL,
	"lines" jsonb NOT NULL,
	"net_kobo" bigint NOT NULL,
	"vat_rate_bp" integer NOT NULL,
	"vat_kobo" bigint NOT NULL,
	"total_kobo" bigint NOT NULL,
	"period_starts_at" timestamp with time zone NOT NULL,
	"period_ends_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_invoices_number_unique" UNIQUE("number"),
	CONSTRAINT "billing_invoices_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "billing_invoices_bill_key" UNIQUE("tenant_id","bill_id")
);
--> statement-breakpoint
CREATE TABLE "billing_mandates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"bill_id" uuid NOT NULL,
	"email" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "billing_mandates_reference_key" UNIQUE("tenant_id","reference")
);
--> statement-breakpoint
CREATE TABLE "billing_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"notice_key" text NOT NULL,
	"kind" text NOT NULL,
	"invoice_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "billing_notices_key" UNIQUE("tenant_id","notice_key")
);
--> statement-breakpoint
CREATE TABLE "billing_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"method" text NOT NULL,
	"status" text DEFAULT 'started' NOT NULL,
	"amount_kobo" bigint NOT NULL,
	"authorization_id" uuid,
	"checkout_url" text,
	"channel" text,
	"failure" text,
	"surplus" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	CONSTRAINT "billing_payments_reference_unique" UNIQUE("reference"),
	CONSTRAINT "billing_payments_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "billing_schedule" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "current_period_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "billing_interval" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "paid_stations" integer;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "anchor_day" integer;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "next_plan_version_id" uuid;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "next_interval" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "cancel_at_period_end" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_authorizations" ADD CONSTRAINT "billing_authorizations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_bills" ADD CONSTRAINT "billing_bills_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_bills" ADD CONSTRAINT "billing_bills_subscription_fk" FOREIGN KEY ("tenant_id","subscription_id") REFERENCES "public"."subscriptions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_events" ADD CONSTRAINT "billing_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_bill_fk" FOREIGN KEY ("tenant_id","bill_id") REFERENCES "public"."billing_bills"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_payment_fk" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."billing_payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_mandates" ADD CONSTRAINT "billing_mandates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_mandates" ADD CONSTRAINT "billing_mandates_bill_fk" FOREIGN KEY ("tenant_id","bill_id") REFERENCES "public"."billing_bills"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_notices" ADD CONSTRAINT "billing_notices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_notices" ADD CONSTRAINT "billing_notices_invoice_fk" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."billing_invoices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_bill_fk" FOREIGN KEY ("tenant_id","bill_id") REFERENCES "public"."billing_bills"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_authorization_fk" FOREIGN KEY ("tenant_id","authorization_id") REFERENCES "public"."billing_authorizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_authorizations_one_active" ON "billing_authorizations" USING btree ("tenant_id") WHERE active;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_bills_one_open" ON "billing_bills" USING btree ("tenant_id","kind") WHERE status = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "billing_mandates_one_pending" ON "billing_mandates" USING btree ("tenant_id") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "billing_notices_unsent_idx" ON "billing_notices" USING btree ("tenant_id") WHERE sent_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_payments_one_under_way" ON "billing_payments" USING btree ("tenant_id","bill_id") WHERE status IN ('started', 'processing');--> statement-breakpoint
CREATE INDEX "billing_schedule_next_at_idx" ON "billing_schedule" USING btree ("next_at");--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_next_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("next_plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_interval_known
  CHECK (billing_interval IN ('monthly', 'quarterly', 'annual') AND (next_interval IS NULL OR next_interval IN ('monthly', 'quarterly', 'annual')));
--> statement-breakpoint
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_paid_stations_positive
  CHECK (paid_stations > 0 AND anchor_day BETWEEN 1 AND 31);
--> statement-breakpoint
ALTER TABLE billing_bills
  ADD CONSTRAINT billing_bills_kind_known CHECK (kind IN ('subscribe', 'renewal', 'stations', 'upgrade')),
  ADD CONSTRAINT billing_bills_status_known CHECK (status IN ('open', 'paid', 'void')),
  ADD CONSTRAINT billing_bills_sums CHECK (net_kobo >= 0 AND vat_kobo >= 0 AND total_kobo = net_kobo + vat_kobo),
  ADD CONSTRAINT billing_bills_paid_at CHECK ((status = 'paid') = (paid_at IS NOT NULL));
--> statement-breakpoint
ALTER TABLE billing_payments
  ADD CONSTRAINT billing_payments_method_known CHECK (method IN ('checkout', 'authorization', 'transfer')),
  ADD CONSTRAINT billing_payments_status_known
    CHECK (status IN ('started', 'processing', 'succeeded', 'failed', 'mismatch')),
  ADD CONSTRAINT billing_payments_amount CHECK (amount_kobo > 0),
  ADD CONSTRAINT billing_payments_settled
    CHECK ((status IN ('succeeded', 'failed', 'mismatch')) = (settled_at IS NOT NULL));
--> statement-breakpoint
ALTER TABLE billing_mandates
  ADD CONSTRAINT billing_mandates_status_known CHECK (status IN ('pending', 'active', 'failed'));
--> statement-breakpoint
ALTER TABLE billing_authorizations
  ADD CONSTRAINT billing_authorizations_removed CHECK (active = (removed_at IS NULL));
--> statement-breakpoint
ALTER TABLE billing_invoices
  ADD CONSTRAINT billing_invoices_sums CHECK (total_kobo = net_kobo + vat_kobo);
--> statement-breakpoint
ALTER TABLE billing_invoice_counter ADD CONSTRAINT billing_invoice_counter_one_row CHECK (id = 1);
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('billing_bills');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('billing_authorizations');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('billing_payments');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('billing_mandates');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('billing_invoices');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('billing_events');
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('billing_notices');
--> statement-breakpoint
-- What was owed and what was tried never changes; only how it ended does.
REVOKE UPDATE, DELETE, TRUNCATE ON billing_bills, billing_payments, billing_authorizations, billing_mandates, billing_notices FROM app_user;
--> statement-breakpoint
GRANT UPDATE (status, paid_at) ON billing_bills TO app_user;
--> statement-breakpoint
GRANT UPDATE (status, checkout_url, channel, failure, surplus, checked_at, settled_at) ON billing_payments TO app_user;
--> statement-breakpoint
GRANT UPDATE (status, settled_at) ON billing_mandates TO app_user;
--> statement-breakpoint
GRANT UPDATE (active, removed_at) ON billing_authorizations TO app_user;
--> statement-breakpoint
GRANT UPDATE (attempts, sent_at) ON billing_notices TO app_user;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON billing_invoices, billing_events FROM app_user;
--> statement-breakpoint
CREATE TRIGGER billing_invoices_append_only BEFORE UPDATE OR DELETE ON billing_invoices
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER billing_invoices_no_truncate BEFORE TRUNCATE ON billing_invoices
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER billing_events_append_only BEFORE UPDATE OR DELETE ON billing_events
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER billing_events_no_truncate BEFORE TRUNCATE ON billing_events
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON platform_settings FROM app_user;
--> statement-breakpoint
-- BIL-07: numbers go up by one and never back, so the series has no gap and no double.
INSERT INTO billing_invoice_counter (id, last_number) VALUES (1, 0);
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON billing_invoice_counter FROM app_user;
--> statement-breakpoint
GRANT UPDATE (last_number) ON billing_invoice_counter TO app_user;
--> statement-breakpoint
CREATE FUNCTION app_private.next_invoice_number_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR NEW.last_number <> OLD.last_number + 1 THEN
    RAISE EXCEPTION 'The invoice number only goes up by one';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER billing_invoice_counter_by_one BEFORE INSERT OR UPDATE OR DELETE ON billing_invoice_counter
  FOR EACH ROW EXECUTE FUNCTION app_private.next_invoice_number_only();
--> statement-breakpoint
-- The worker looks at a business again as soon as its subscription is made or its stations change.
CREATE FUNCTION app_private.schedule_billing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.billing_schedule (tenant_id, next_at) VALUES (NEW.tenant_id, now())
    ON CONFLICT (tenant_id) DO UPDATE SET next_at = least(public.billing_schedule.next_at, now());
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER subscriptions_schedule_billing AFTER INSERT ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION app_private.schedule_billing();
--> statement-breakpoint
CREATE TRIGGER stations_schedule_billing AFTER INSERT OR UPDATE OF archived_at ON stations
  FOR EACH ROW EXECUTE FUNCTION app_private.schedule_billing();
--> statement-breakpoint
-- The owner too is held by row security, so it is lifted for the one statement that fills the schedule.
ALTER TABLE subscriptions NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO billing_schedule (tenant_id) SELECT tenant_id FROM subscriptions ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
