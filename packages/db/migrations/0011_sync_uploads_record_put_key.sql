-- DEV-05: a record created on a device is applied once, whatever opId it is re-uploaded under.
-- Reversible: DROP INDEX "sync_uploads_record_put_key";

-- Pre-check (CTO decision, 19 Dec 2026): stop with the list of duplicate uploads, not a raw index
-- error. Nothing is deduplicated here. Row-level security applies to app_owner too, so the check
-- reads each tenant in turn, finding tenants through their members (own_memberships policy).
DO $$
DECLARE
  member uuid;
  tenant uuid;
  tenant_ids uuid[] := '{}';
  found text[];
  duplicates text[] := '{}';
BEGIN
  PERFORM set_config('app.tenant_id', '', true);
  FOR member IN SELECT id FROM users LOOP
    PERFORM set_config('app.user_id', member::text, true);
    tenant_ids := tenant_ids || ARRAY(SELECT tenant_id FROM memberships);
  END LOOP;
  PERFORM set_config('app.user_id', '', true);

  FOR tenant IN SELECT DISTINCT unnest(tenant_ids) ORDER BY 1 LOOP
    PERFORM set_config('app.tenant_id', tenant::text, true);
    SELECT array_agg(line ORDER BY line) INTO found FROM (
      SELECT format('tenant %s, %s record %s: uploads %s', tenant_id, table_name, record_id,
                    string_agg(id::text, ', ' ORDER BY received_at, id)) AS line
        FROM sync_uploads
       WHERE op = 'PUT' AND status IN ('applied', 'held')
       GROUP BY tenant_id, table_name, record_id
      HAVING count(*) > 1) AS repeated;
    duplicates := duplicates || coalesce(found, '{}');
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);

  IF cardinality(duplicates) > 0 THEN
    RAISE EXCEPTION E'Migration 0011 stopped: % record(s) in sync_uploads were applied or held more than once (DEV-05). Resolve these uploads, then migrate again:\n%',
      cardinality(duplicates), array_to_string(duplicates, E'\n')
      USING ERRCODE = 'unique_violation';
  END IF;

  BEGIN
    CREATE UNIQUE INDEX "sync_uploads_record_put_key" ON "sync_uploads" USING btree ("tenant_id","table_name","record_id") WHERE "sync_uploads"."op" = 'PUT' AND "sync_uploads"."status" IN ('applied', 'held');
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Migration 0011 stopped: sync_uploads holds duplicate applied or held uploads in a tenant with no active member, so they cannot be listed here (DEV-05). Resolve them, then migrate again.'
      USING ERRCODE = 'unique_violation';
  END;
END $$;
