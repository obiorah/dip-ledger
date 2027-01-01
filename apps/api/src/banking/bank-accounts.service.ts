import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  bankAccounts,
  eq,
  isNull,
  sql,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import type { BankAccount, bankAccountChange, bankAccountInput } from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { refuse } from '../setup/setup-access.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';

type Input = (typeof bankAccountInput)['_output'];
type Change = (typeof bankAccountChange)['_output'];

const shown = (row: typeof bankAccounts.$inferSelect): BankAccount => ({
  id: row.id,
  bankName: row.bankName,
  name: row.name,
  lastDigits: row.lastDigits,
  archived: row.archivedAt !== null,
});

/** RPT-09: the bank accounts of the business, kept by owners and accountants (reports.company.view). */
@Injectable()
export class BankAccountsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  list(auth: TenantAuth): Promise<BankAccount[]> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const rows = await tx
        .select()
        .from(bankAccounts)
        .orderBy(asc(bankAccounts.bankName), asc(bankAccounts.name), asc(bankAccounts.id));
      return rows.map(shown);
    });
  }

  add(auth: TenantAuth, input: Input): Promise<BankAccount> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await this.assertNameFree(tx, auth.tenantId, input);
      const [row] = await tx
        .insert(bankAccounts)
        .values({ tenantId: auth.tenantId, ...input, createdBy: auth.userId })
        .returning();
      const account = shown(row!);
      await this.audit.record(tx, actorOf(auth), {
        action: 'bank_account.add',
        entityType: 'bank_account',
        entityId: account.id,
        before: null,
        after: account,
      });
      return account;
    });
  }

  change(auth: TenantAuth, id: string, { archived }: Change): Promise<BankAccount> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [row] = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, id));
      if (!row) throw new NotFoundException('No such bank account');
      const before = shown(row);
      if (before.archived === archived) return before;
      if (!archived) await this.assertNameFree(tx, auth.tenantId, row);
      const [changed] = await tx
        .update(bankAccounts)
        .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
        .where(eq(bankAccounts.id, id))
        .returning();
      const after = shown(changed!);
      await this.audit.record(tx, actorOf(auth), {
        action: archived ? 'bank_account.archive' : 'bank_account.restore',
        entityType: 'bank_account',
        entityId: id,
        before,
        after,
      });
      return after;
    });
  }

  private async assertNameFree(
    tx: TenantTx,
    tenantId: string,
    of: { bankName: string; name: string },
  ) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`bank_accounts:${tenantId}`}))`);
    const [same] = await tx
      .select({ id: bankAccounts.id })
      .from(bankAccounts)
      .where(
        and(
          sql`lower(${bankAccounts.bankName}) = lower(${of.bankName})`,
          sql`lower(${bankAccounts.name}) = lower(${of.name})`,
          isNull(bankAccounts.archivedAt),
        ),
      );
    if (same) refuse('NAME_TAKEN', 'There is already an account with that bank and name');
  }
}
