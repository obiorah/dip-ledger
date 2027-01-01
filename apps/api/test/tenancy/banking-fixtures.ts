// PLT-01 cross-tenant suite for the bank (RPT-09). A lodgement, its days and its reversal are append-only for the
// battery; bank accounts are settings, archived and never deleted.
import { randomUUID } from 'node:crypto';
import type { AdminClient } from '@dip-ledger/db/testing';
import type { TableFixture, TenantRefs } from './fixtures.js';

/** A bank account with a lodgement and a statement of one matched line, none of them taken back. */
export interface BankRefs {
  accountId: string;
  lodgementId: string;
  statementId: string;
  lineId: string;
  matchId: string;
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

const statementRow = (
  tenantId: string,
  refs: TenantRefs & { bank: BankRefs },
  id: string = randomUUID(),
) => ({
  id,
  tenant_id: tenantId,
  bank_account_id: refs.bank.accountId,
  file_name: 'battery.csv',
  from_day: '2026-12-01',
  to_day: '2026-12-20',
  lines_in_file: 1,
  lines_added: 1,
  trading_day: '2026-12-20',
  created_by: refs.userId,
});

const lineRow = (
  tenantId: string,
  refs: TenantRefs & { bank: BankRefs },
  id: string = randomUUID(),
) => ({
  id,
  tenant_id: tenantId,
  bank_account_id: refs.bank.accountId,
  statement_id: refs.bank.statementId,
  file_row: 2,
  line_day: '2026-12-10',
  amount_kobo: '5000',
  narration: 'Battery',
});

const matchRow = (
  tenantId: string,
  refs: TenantRefs & { bank: BankRefs },
  id: string = randomUUID(),
) => ({
  id,
  tenant_id: tenantId,
  line_id: refs.bank.lineId,
  record_kind: 'fuel_sale',
  record_id: randomUUID(),
  station_id: refs.stationId,
  amount_kobo: '5000',
  trading_day: '2026-12-20',
  matched_by: refs.userId,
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
  bank_statements: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => statementRow(tenantId, bank(refs)),
  },
  bank_statement_lines: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => lineRow(tenantId, bank(refs)),
  },
  bank_statement_reversals: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      statement_id: bank(refs).bank.statementId,
      reason: 'Battery',
      trading_day: '2026-12-20',
      reversed_by: bank(refs).userId,
    }),
  },
  bank_matches: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => matchRow(tenantId, bank(refs)),
  },
  bank_match_undos: {
    column: 'tenant_id',
    appendOnly: true,
    values: (tenantId, refs) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      match_id: bank(refs).bank.matchId,
      trading_day: '2026-12-20',
      undone_by: bank(refs).userId,
    }),
  },
};

export async function createBankRefs(
  admin: AdminClient,
  tenantId: string,
  refs: TenantRefs,
): Promise<BankRefs> {
  const ids: BankRefs = {
    accountId: randomUUID(),
    lodgementId: randomUUID(),
    statementId: randomUUID(),
    lineId: randomUUID(),
    matchId: randomUUID(),
  };
  const all = { ...refs, bank: ids };
  const insert = (table: string, row: Record<string, unknown>) =>
    admin.query(
      `INSERT INTO ${table} (${Object.keys(row).join(', ')})
       VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`)})`,
      Object.values(row),
    );
  await insert('bank_accounts', accountRow(tenantId, refs, ids.accountId));
  await insert('lodgements', lodgementRow(tenantId, all, ids.lodgementId));
  await insert('bank_statements', statementRow(tenantId, all, ids.statementId));
  await insert('bank_statement_lines', lineRow(tenantId, all, ids.lineId));
  await insert('bank_matches', matchRow(tenantId, all, ids.matchId));
  return ids;
}
