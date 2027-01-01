CREATE TABLE "provider_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "provider_settings_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"provider" text NOT NULL,
	"source" text NOT NULL,
	"mode" text,
	"details" jsonb NOT NULL,
	"secret_encrypted" text,
	"secret_last4" text,
	"created_by" uuid NOT NULL,
	"created_by_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_settings_seq_unique" UNIQUE("seq"),
	CONSTRAINT "provider_settings_provider" CHECK (provider IN ('paystack', 'email')),
	CONSTRAINT "provider_settings_mode" CHECK (mode IN ('test', 'live')),
	CONSTRAINT "provider_settings_source" CHECK ((source = 'console' AND secret_encrypted IS NOT NULL AND secret_last4 IS NOT NULL
           AND (provider <> 'paystack' OR mode IS NOT NULL)) OR (source = 'environment' AND secret_encrypted IS NULL))
);
--> statement-breakpoint
CREATE TABLE "provider_status" (
	"provider" text NOT NULL,
	"event" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"detail" text,
	CONSTRAINT "provider_status_provider_event_pk" PRIMARY KEY("provider","event")
);
--> statement-breakpoint
DROP INDEX "billing_authorizations_one_active";--> statement-breakpoint
-- ADR 0032: no live key was ever used before this, so what is there is from test mode.
ALTER TABLE "billing_authorizations" ADD COLUMN "mode" text DEFAULT 'test' NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_authorizations" ALTER COLUMN "mode" DROP DEFAULT;--> statement-breakpoint
-- ADR 0032: no live key was ever used before this, so what is there is from test mode.
ALTER TABLE "billing_mandates" ADD COLUMN "mode" text DEFAULT 'test' NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_mandates" ALTER COLUMN "mode" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "billing_payments" ADD COLUMN "mode" text;--> statement-breakpoint
-- Written this way because the owner of the tables sees no tenant's rows, so an UPDATE would change none.
ALTER TABLE "billing_payments" ALTER COLUMN "mode" TYPE text USING CASE WHEN method = 'transfer' THEN NULL ELSE 'test' END;--> statement-breakpoint
CREATE INDEX "provider_settings_latest_idx" ON "provider_settings" USING btree ("provider","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_authorizations_one_active" ON "billing_authorizations" USING btree ("tenant_id","mode") WHERE active;--> statement-breakpoint
ALTER TABLE "billing_authorizations" ADD CONSTRAINT "billing_authorizations_mode" CHECK (mode IN ('test', 'live'));--> statement-breakpoint
ALTER TABLE "billing_mandates" ADD CONSTRAINT "billing_mandates_mode" CHECK (mode IN ('test', 'live'));--> statement-breakpoint
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_mode" CHECK (CASE WHEN method = 'transfer' THEN mode IS NULL ELSE mode IS NOT NULL AND mode IN ('test', 'live') END);--> statement-breakpoint
-- ADR 0032: three roles, none of which can do what the others do. Nobody takes a row away or changes one, except for
-- app_keys, which writes a secret again when the encryption key changes.
REVOKE ALL ON provider_settings, provider_status FROM app_user;
--> statement-breakpoint
GRANT INSERT ON provider_settings TO app_console;
--> statement-breakpoint
GRANT SELECT (id, seq, provider, source, mode, details, secret_last4, created_by, created_by_email, created_at)
  ON provider_settings TO app_console;
--> statement-breakpoint
GRANT SELECT ON provider_status TO app_console;
--> statement-breakpoint
GRANT SELECT, UPDATE (secret_encrypted) ON provider_settings TO app_keys;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON provider_status TO app_keys;
--> statement-breakpoint
CREATE TRIGGER provider_settings_no_delete BEFORE DELETE ON provider_settings
  FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
CREATE TRIGGER provider_settings_no_truncate BEFORE TRUNCATE ON provider_settings
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
