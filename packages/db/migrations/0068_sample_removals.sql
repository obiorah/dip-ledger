CREATE TABLE "sample_removals" (
	"sample_id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"last_error" text
);
--> statement-breakpoint
-- The console sees no sample anywhere: not in its list, its metrics or its contacts (ONB-05, ADR 0034). Restrictive, so it
-- narrows console_read, and put there by the function that opens a table to the console, so that no later one is forgotten.
CREATE FUNCTION app_private.hide_samples_from_console(target regclass) RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = target AND polname = 'console_no_samples') THEN
    EXECUTE format(
      'CREATE POLICY console_no_samples ON %s AS RESTRICTIVE FOR SELECT TO app_console USING (%I NOT IN (SELECT s.tenant_id FROM public.sample_tenants s))',
      target, CASE WHEN target = 'public.tenants'::regclass THEN 'id' ELSE 'tenant_id' END);
  END IF;
END
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_private.console_may_read(target regclass, VARIADIC columns name[]) RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE format('GRANT SELECT (%s) ON %s TO app_console',
    (SELECT string_agg(quote_ident(c), ', ') FROM unnest(columns) c), target);
  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = target AND polname = 'console_read') THEN
    EXECUTE format('CREATE POLICY console_read ON %s FOR SELECT TO app_console USING (true)', target);
  END IF;
  PERFORM app_private.hide_samples_from_console(target);
END
$fn$;
--> statement-breakpoint
DO $do$
DECLARE t regclass;
BEGIN
  FOR t IN SELECT polrelid::regclass FROM pg_policy WHERE polname = 'console_read' LOOP
    PERFORM app_private.hide_samples_from_console(t);
  END LOOP;
END
$do$;
--> statement-breakpoint
-- Which businesses are samples, and which real one has one: all the console says about them.
GRANT SELECT (tenant_id, real_tenant_id, created_at) ON sample_tenants TO app_console;
--> statement-breakpoint
REVOKE TRUNCATE ON sample_removals FROM app_user;
--> statement-breakpoint
-- A sample has no bill, so the worker never has to look at it: its station does not put it in the schedule.
CREATE OR REPLACE FUNCTION app_private.schedule_billing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM public.sample_tenants s WHERE s.tenant_id = NEW.tenant_id) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.billing_schedule (tenant_id, next_at) VALUES (NEW.tenant_id, now())
    ON CONFLICT (tenant_id) DO UPDATE SET next_at = least(public.billing_schedule.next_at, now());
  RETURN NULL;
END $$;
