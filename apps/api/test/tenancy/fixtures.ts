// PLT-01 cross-tenant suite: one entry per tenant table. tables.test.ts fails if a table in the
// migrated schema has no entry here, so a new table can't ship without being tested for isolation.
//
// `values(tenantId)` returns the columns for one valid row of that tenant. Rows are inserted by the
// superuser during setup, so they may reference other tables' rows created for the same tenant.

export interface TableFixture {
  /** The column RLS keys on: `id` for the tenant root, `tenant_id` everywhere else. */
  column: 'id' | 'tenant_id';
  values(tenantId: string): Record<string, unknown>;
}

export const TABLE_FIXTURES: Record<string, TableFixture> = {
  tenants: {
    column: 'id',
    values: (tenantId) => ({ id: tenantId, name: `Tenant ${tenantId.slice(0, 8)}` }),
  },
};
