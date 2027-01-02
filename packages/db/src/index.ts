// Drizzle schema, migrations and the withTenant helper (PLT-01, PLT-02).
export * from './schema/index.js';
export { createTenantDatabase, appRoleProblems } from './tenant.js';
export {
  createConsoleDatabase,
  createKeysDatabase,
  type ConsoleDatabase,
  type ConsoleTx,
} from './console.js';
export { createSampleEraser, SampleNotErased, type SampleEraser } from './samples.js';
export { hashPin, sha256, verifyPin } from './secrets.js';
export type { Schema, TenantContext, TenantDatabase, TenantTx } from './tenant.js';
export {
  migrateDatabase,
  APP_ROLE,
  CONSOLE_ROLE,
  KEYS_ROLE,
  OWNER_ROLE,
  REPLICATION_ROLE,
  SAMPLE_ERASER_ROLE,
  SYNC_PUBLICATION,
  SYNC_STORAGE_ROLE,
} from './migrate.js';
export type { MigrateUrls } from './migrate.js';
export {
  ALLOWED_POLICIES,
  APPEND_ONLY_TABLES,
  checkRls,
  CONSOLE_READS,
  expectedPolicyExpression,
  NON_TENANT_TABLES,
  READ_ONLY_TABLES,
  POLICY_NAME,
  TENANT_ROOT,
} from './rls-check.js';
// The query builder helpers the API needs, so it uses this package's Drizzle and no second copy.
export {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  exists,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
export type { SQL } from 'drizzle-orm';
export { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
