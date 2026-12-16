// Drizzle table definitions. Every tenant-owned table needs, in its migration:
//   SELECT app_private.enable_tenant_rls('<table>');
// and an entry in apps/api/test/tenancy/fixtures.ts. CI fails without both (PLT-01).
export * from './tenants.js';
