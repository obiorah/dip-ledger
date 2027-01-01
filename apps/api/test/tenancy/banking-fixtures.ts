// PLT-01 cross-tenant suite for the bank (RPT-09). A lodgement, its days and its reversal are append-only for the
// battery; bank accounts are settings, archived and never deleted.
import { randomUUID } from 'node:crypto';
import type { AdminClient } from '@dip-ledger/db/testing';
import type { TableFixture, TenantRefs } from './fixtures.js';

/** A bank account and a lodgement into it, not reversed. */
export interface BankRefs {
  accountId: string;
  lodgementId: string;
}

function bank(refs: TenantRefs | undefined): TenantRefs & { bank: BankRefs } {
  if (!refs?.bank) throw new Error('This fixture needs the bank refs from createBankRefs');
  return refs as TenantRefs & { bank: BankRefs };
}

const accountRow = (tenantId: string, refs: TenantRefs, id: string) => ({
  id,
  tenant_id: tenantId,
  bank_name: 'Battery Bank',
  name: `Account ${id.slice(0, 8)}`,
  last_digits: '1234',
  created_by: refs.userId,
});

const lodgementRow = (
  tenantId: string,
  refs: TenantRefs & { bank: BankRefs },
  id: string = randomUUID(),
) => ({
  id,
  tenant_id: tenantId,
  station_id: refs.stationId,
  bank_account_id: refs.bank.accountId,
  amount_kobo: '5000000',
  reference: `T-${id.slice(0, 8)}`,
  lodged_on: '2026-12-20',
  trading_day: '2026-12-20',
  created_by: refs.userId,
});

let day = 0;

export const BANK_FIXTURES: Record<string, TableFixture> = {
  bank_accounts: {
    column: 'tenant_id',
    noDelete: true,
    values: (tenantId, refs) => accountRow(tenantId, bank(refs), randomUUID()),
  },
  lodgements: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => lodgementRow(tenantId, bank(refs)),
  },
  lodgement_days: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      tenant_id: tenantId,
      station_id: bank(refs).stationId,
      lodgement_id: bank(refs).bank.lodgementId,
      // A new day each time: a lodgement has a day once.
      covered_day: new Date(Date.UTC(2026, 0, 1 + day++)).toISOString().slice(0, 10),
      amount_kobo: '100',
    }),
  },
  lodgement_reversals: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      station_id: bank(refs).stationId,
      lodgement_id: bank(refs).bank.lodgementId,
      reason: 'Battery',
      trading_day: '2026-12-20',
      reversed_by: bank(refs).userId,
    }),
  },
};

export async function createBankRefs(
  admin: AdminClient,
  tenantId: string,
  refs: TenantRefs,
): Promise<BankRefs> {
  const ids: BankRefs = { accountId: randomUUID(), lodgementId: randomUUID() };
  const insert = (table: string, row: Record<string, unknown>) =>
    admin.query(
      `INSERT INTO ${table} (${Object.keys(row).join(', ')})
       VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`)})`,
      Object.values(row),
    );
  await insert('bank_accounts', accountRow(tenantId, refs, ids.accountId));
  await insert('lodgements', lodgementRow(tenantId, { ...refs, bank: ids }, ids.lodgementId));
  return ids;
}
