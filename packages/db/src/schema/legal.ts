import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './tenants.js';

/**
 * NFR-08: who accepted which version of our texts for the business, and when. One row per text, append-only.
 * The texts themselves are in the code (`apps/web/lib/legal-texts.ts`), each old version in its history.
 */
export const legalAcceptances = pgTable(
  'legal_acceptances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id').notNull(),
    document: text('document', { enum: ['privacy', 'terms', 'processing'] }).notNull(),
    version: text('version').notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('legal_acceptances_tenant_idx').on(table.tenantId, table.document)],
);
