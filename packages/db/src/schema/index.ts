// Drizzle table definitions. Every tenant-owned table needs, in its migration:
//   SELECT app_private.enable_tenant_rls('<table>');
// and an entry in apps/api/test/tenancy/fixtures.ts. CI fails without both (PLT-01).
export * from './tenants.js';
export * from './auth.js';
export * from './plans.js';
export * from './addons.js';
export * from './app-versions.js';
export * from './staff.js';
export * from './audit.js';
export * from './subscriptions.js';
export * from './sync.js';
export * from './setup.js';
export * from './shifts.js';
export * from './notifications.js';
export * from './mart.js';
export * from './wet-stock.js';
export * from './documents.js';
export * from './mart-stock.js';
export * from './expenses.js';
export * from './signups.js';
export * from './onboarding.js';
export * from './billing.js';
export * from './platform.js';
export * from './provider-settings.js';
export * from './reports.js';
export * from './banking.js';
export * from './pin-approvals.js';
export * from './legal.js';
