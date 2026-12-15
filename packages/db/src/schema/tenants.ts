import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// The tenant root (PLT-01). A tenant is one business; every tenant-owned table carries its id.
// RLS on this table keys on `id`: a transaction sees only the tenant it is set to.
// Further columns (status, plan, trading-day start…) arrive with the ONB, BIL and SET work.
export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
