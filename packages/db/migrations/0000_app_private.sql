-- PLT-01 / PLT-02: grants for app_user and the helper every tenant table's migration calls.
-- Runs as app_owner. The app_owner and app_user roles exist already (pnpm db:migrate creates them).
-- One-way: drizzle-kit has no down migrations. To undo by hand: DROP SCHEMA app_private CASCADE and
-- ALTER DEFAULT PRIVILEGES FOR ROLE app_owner REVOKE ALL ON TABLES, SEQUENCES FROM app_user.

-- Internal to migrations; app_user gets no access to it.
CREATE SCHEMA app_private;
--> statement-breakpoint
REVOKE ALL ON SCHEMA app_private FROM PUBLIC;
--> statement-breakpoint
-- Every table and sequence app_owner creates from here on is usable by app_user, subject to RLS.
-- Append-only ledgers revoke UPDATE and DELETE again in their own migration (ARCHITECTURE rule 6).
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner GRANT USAGE, SELECT ON SEQUENCES TO app_user;
--> statement-breakpoint
-- Turns on forced row-level security with the one tenant policy (checked by pnpm db:check-rls).
-- No tenant set, or an empty one, matches no row: nullif turns '' into NULL, and NULL = x is never true.
CREATE FUNCTION app_private.enable_tenant_rls(target regclass, tenant_column name DEFAULT 'tenant_id')
RETURNS void
LANGUAGE plpgsql
AS $fn$
BEGIN
  EXECUTE format('ALTER TABLE %1$s ENABLE ROW LEVEL SECURITY', target);
  EXECUTE format('ALTER TABLE %1$s FORCE ROW LEVEL SECURITY', target);
  EXECUTE format(
    $sql$CREATE POLICY tenant_isolation ON %1$s FOR ALL TO PUBLIC
         USING (%2$I = nullif(current_setting('app.tenant_id', true), '')::uuid)
         WITH CHECK (%2$I = nullif(current_setting('app.tenant_id', true), '')::uuid)$sql$,
    target, tenant_column);
END
$fn$;
