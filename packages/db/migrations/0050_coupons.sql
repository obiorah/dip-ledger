CREATE TABLE "billing_coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"coupon_id" uuid NOT NULL,
	"code" text NOT NULL,
	"kind" text NOT NULL,
	"percent_bp" integer,
	"amount_kobo" bigint,
	"months_left" integer NOT NULL,
	"months_in_period" integer DEFAULT 0 NOT NULL,
	"applied_by" uuid,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_coupons_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "billing_coupons_once_key" UNIQUE("tenant_id","coupon_id")
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"kind" text NOT NULL,
	"percent_bp" integer,
	"amount_kobo" bigint,
	"months" integer NOT NULL,
	"max_redemptions" integer,
	"redemptions" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "billing_bills" ADD COLUMN "by_transfer" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_coupons" ADD CONSTRAINT "billing_coupons_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_coupons" ADD CONSTRAINT "billing_coupons_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_coupons_one_in_use" ON "billing_coupons" USING btree ("tenant_id") WHERE months_left > 0;
--> statement-breakpoint
ALTER TABLE coupons
  ADD CONSTRAINT coupons_code_shape CHECK (code ~ '^[A-Z0-9-]{3,40}$'),
  ADD CONSTRAINT coupons_discount CHECK (
    (kind = 'percent' AND percent_bp BETWEEN 1 AND 10000 AND amount_kobo IS NULL)
    OR (kind = 'fixed' AND amount_kobo > 0 AND percent_bp IS NULL)),
  ADD CONSTRAINT coupons_months CHECK (months BETWEEN 1 AND 60),
  ADD CONSTRAINT coupons_max CHECK (redemptions >= 0 AND (max_redemptions IS NULL OR redemptions <= max_redemptions));
--> statement-breakpoint
ALTER TABLE billing_coupons
  ADD CONSTRAINT billing_coupons_months CHECK (months_left >= 0 AND months_in_period >= 0);
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON coupons FROM app_user;
--> statement-breakpoint
GRANT UPDATE (redemptions) ON coupons TO app_user;
--> statement-breakpoint
-- BIL-09: a redemption is counted one at a time and never given back.
CREATE FUNCTION app_private.one_more_redemption() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.redemptions <> OLD.redemptions AND NEW.redemptions <> OLD.redemptions + 1 THEN
    RAISE EXCEPTION 'A coupon''s redemptions only go up by one';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER coupons_one_more_redemption BEFORE UPDATE ON coupons
  FOR EACH ROW EXECUTE FUNCTION app_private.one_more_redemption();
--> statement-breakpoint
SELECT app_private.enable_tenant_rls('billing_coupons');
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON billing_coupons FROM app_user;
--> statement-breakpoint
GRANT UPDATE (months_left, months_in_period) ON billing_coupons TO app_user;
--> statement-breakpoint
GRANT UPDATE (by_transfer) ON billing_bills TO app_user;
