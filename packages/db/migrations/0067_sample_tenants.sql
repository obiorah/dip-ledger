CREATE TABLE "sample_tenants" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"real_tenant_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sample_tenants_owner_user_id_unique" UNIQUE("owner_user_id")
);
--> statement-breakpoint
ALTER TABLE "sample_tenants" ADD CONSTRAINT "sample_tenants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sample_tenants" ADD CONSTRAINT "sample_tenants_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- ONB-05, ADR 0034: sample data lives in a business of its own, which can be erased.

-- Whether a business is a sample. As the owner of the table, so that a policy and a trigger can ask for any role.
CREATE FUNCTION app_private.is_sample(tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.sample_tenants s WHERE s.tenant_id = tenant)
$fn$;
--> statement-breakpoint
-- A business cannot change its id or the moment it was made: the mark below is held to that moment.
CREATE FUNCTION app_private.tenant_birth_fixed() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.id <> OLD.id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'tenants: id and created_at never change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER tenants_birth_fixed BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION app_private.tenant_birth_fixed();
--> statement-breakpoint
-- The mark comes only in the transaction that makes the business, never changes, and goes only with the business.
CREATE FUNCTION app_private.sample_mark_fixed() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  before_tenant text := current_setting('app.tenant_id', true);
  tenant uuid := CASE TG_OP WHEN 'INSERT' THEN NEW.tenant_id ELSE OLD.tenant_id END;
  made_at timestamptz;
BEGIN
  IF TG_OP IN ('INSERT', 'DELETE') THEN
    -- The policies of tenants hold here too, so look as that business.
    PERFORM set_config('app.tenant_id', tenant::text, true);
    SELECT created_at INTO made_at FROM public.tenants WHERE id = tenant;
    PERFORM set_config('app.tenant_id', coalesce(before_tenant, ''), true);
    IF TG_OP = 'INSERT' AND made_at = transaction_timestamp() THEN RETURN NEW; END IF;
    IF TG_OP = 'DELETE' AND made_at IS NULL THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'sample_tenants: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege',
      HINT = 'A business is a sample from its first moment to its last, or never.';
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER sample_tenants_fixed BEFORE INSERT OR UPDATE OR DELETE ON sample_tenants
  FOR EACH ROW EXECUTE FUNCTION app_private.sample_mark_fixed();
--> statement-breakpoint
CREATE TRIGGER sample_tenants_no_truncate BEFORE TRUNCATE ON sample_tenants
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.refuse_change();
--> statement-breakpoint
-- With the mark go what has no tenant_id: the made-up staff, known by their address, and who had it open.
CREATE FUNCTION app_private.sample_gone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
BEGIN
  UPDATE public.sessions SET active_tenant_id = NULL WHERE active_tenant_id = OLD.tenant_id;
  DELETE FROM public.users WHERE email LIKE '%@' || OLD.tenant_id || '.sample.invalid';
  RETURN NULL;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER sample_tenants_gone AFTER DELETE ON sample_tenants
  FOR EACH ROW EXECUTE FUNCTION app_private.sample_gone();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON sample_tenants FROM app_user;
--> statement-breakpoint

-- The one exception to "append-only": the eraser deletes a row of a sample. An UPDATE and a TRUNCATE stay refused for
-- samples too, and for a row of any other business, or of none, nothing changes, whoever asks.
CREATE OR REPLACE FUNCTION app_private.refuse_change() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW' AND current_user = 'app_sample_eraser' THEN
    IF app_private.is_sample((to_jsonb(OLD) ->> 'tenant_id')::uuid) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$fn$;
--> statement-breakpoint

-- The second lock: the eraser sees rows of samples only, on every tenant table. Restrictive, so it narrows
-- tenant_isolation. enable_tenant_rls adds it, so that a new table has it without anybody thinking of it.
CREATE FUNCTION app_private.let_samples_be_erased(target regclass, tenant_column name DEFAULT 'tenant_id') RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE format(
    'CREATE POLICY samples_only ON %1$s AS RESTRICTIVE FOR ALL TO app_sample_eraser USING (app_private.is_sample(%2$I)) WITH CHECK (false)',
    target, tenant_column);
  EXECUTE format('GRANT SELECT, DELETE ON %s TO app_sample_eraser', target);
END
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_private.enable_tenant_rls(target regclass, tenant_column name DEFAULT 'tenant_id') RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE format('ALTER TABLE %1$s ENABLE ROW LEVEL SECURITY', target);
  EXECUTE format('ALTER TABLE %1$s FORCE ROW LEVEL SECURITY', target);
  EXECUTE format(
    $sql$CREATE POLICY tenant_isolation ON %1$s FOR ALL TO PUBLIC
         USING (%2$I = nullif(current_setting('app.tenant_id', true), '')::uuid)
         WITH CHECK (%2$I = nullif(current_setting('app.tenant_id', true), '')::uuid)$sql$,
    target, tenant_column);
  PERFORM app_private.let_samples_be_erased(target, tenant_column);
END
$fn$;
--> statement-breakpoint
DO $do$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT p.tablename::text AS name, CASE p.tablename WHEN 'tenants' THEN 'id' ELSE 'tenant_id' END AS col
      FROM pg_policies p WHERE p.schemaname = 'public' AND p.policyname = 'tenant_isolation'
  LOOP
    PERFORM app_private.let_samples_be_erased(format('public.%I', t.name)::regclass, t.col::name);
  END LOOP;
END
$do$;
--> statement-breakpoint
-- The trigger runs as whoever deletes, and has to ask is_sample.
GRANT USAGE ON SCHEMA app_private TO app_sample_eraser;
--> statement-breakpoint
-- To lock the business while it is erased; the trigger above refuses a real change of its id.
GRANT UPDATE (id) ON tenants TO app_sample_eraser;
--> statement-breakpoint
-- To see, and only to see, that nothing is left in the platform's tables that name a business.
GRANT SELECT (tenant_id) ON billing_schedule, first_steps, platform_admin_log TO app_sample_eraser;
--> statement-breakpoint
GRANT SELECT ON sample_tenants TO app_sample_eraser;
