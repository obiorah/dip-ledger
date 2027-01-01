// RPT-09 (P1.7, ADR 0026): bank statements read from a file and matched with the transfers of the seeded month.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type {
  BankAccount,
  BankStatement,
  LodgementsPage,
  StatementPreview,
  TransferMatching,
} from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { formatNaira } from '@dip-ledger/domain';
import { bootApp, signIn, type ApiClient } from '../support/world.js';
import { seedMonth, type SeededMonth } from '../reports/seeded-month.js';

let app: INestApplication;
let baseUrl: string;
let month: SeededMonth;
let owner: ApiClient;
let account: BankAccount;

const json = async <T>(response: Response, status = 200) => {
  const body = await response.text();
  expect(response.status, body).toBe(status);
  return (body ? JSON.parse(body) : undefined) as T;
};
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withClient(
    inject('testDatabase').adminUrl,
    async (admin) => (await admin.query<T>(text, [month.world.tenantId, ...values])).rows,
  );
const newAccount = async (name: string) =>
  json<BankAccount>(await owner.post('/bank/accounts', { bankName: 'Zenith', name }), 201);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  month = await seedMonth(baseUrl, inject('testDatabase').adminUrl);
  await month.arriveLate();
  owner = month.owner;
  account = await newAccount('Main');
}, 90_000);
afterAll(() => app?.close());

const HEAD = 'Zenith Bank,,,,\nTrans Date,Narration,Reference,Debit,Credit';
const dayFirst = (day: string) => day.split('-').reverse().join('/');
const credit = (day: string, kobo: bigint, narration = 'TRF') =>
  `${dayFirst(day)},"${narration}",,,"${formatNaira(kobo)}"`;
const file = (...lines: string[]) => `${HEAD}\n${lines.join('\n')}\n`;

const preview = (text: string, more: object = {}, client = owner) =>
  client.post('/bank/statements/preview', { bankAccountId: account.id, text, ...more });
async function importFile(text: string, more: object = {}, into = account) {
  const { columns } = await json<StatementPreview>(await preview(text, { bankAccountId: into.id }));
  return owner.post('/bank/statements', {
    id: randomUUID(),
    bankAccountId: into.id,
    fileName: 'january.csv',
    text,
    columns,
    decisions: [],
    ...more,
  });
}
const lineCount = async (accountId = account.id) =>
  Number(
    (
      await rows<{ count: string }>(
        `SELECT count(*) FROM bank_statement_lines l
          WHERE tenant_id = $1 AND bank_account_id = $2
            AND NOT EXISTS (SELECT 1 FROM bank_statement_reversals r WHERE r.statement_id = l.statement_id)`,
        [accountId],
      )
    )[0]!.count,
  );
const day = (index: number) => month.book[index]!.tradingDay;
const matching = async (from = month.from, to = month.to) =>
  json<TransferMatching>(await owner.get(`/bank/matches?from=${from}&to=${to}`));
const match = (...pairs: { lineId: string; kind: string; recordId: string }[]) =>
  owner.post('/bank/matches', { pairs });
const takeBack = async (statement: BankStatement) =>
  json(await owner.post(`/bank/statements/${statement.id}/reversal`, { reason: 'Test' }), 204);

describe('RPT-09 importing a bank statement', () => {
  it('RPT-09 shows the first lines and keeps nothing until the person imports', async () => {
    const text = file(
      `${dayFirst(day(0))},"ADE, OLA",001,,"₦25,000.50"`,
      `${dayFirst(day(1))},CHARGES,,"(1,000.00)",`,
    );
    const shown = await json<StatementPreview>(await preview(text));
    expect(shown).toMatchObject({
      remembered: false,
      columns: { headingRow: 2, date: 0, narration: 1, reference: 2, debit: 3, credit: 4 },
      problems: [],
      summary: { lines: 2, inKobo: '2500050', outKobo: '100000', added: 2, known: 0 },
      lines: [
        { row: 3, amountKobo: '2500050', narration: 'ADE, OLA', reference: '001' },
        { row: 4, amountKobo: '-100000', reference: null },
      ],
    });
    expect(await lineCount()).toBe(0);
  });

  it('RPT-09 imports nothing when one line is bad, and names the line and the reason only', async () => {
    const text = file(credit(day(0), 5000n), `31/02/2027,SECRET NAME,,,SECRET`);
    const body = await json<{ code: string; problems: object[] }>(await importFile(text), 400);
    expect(body).toMatchObject({
      code: 'STATEMENT_PROBLEMS',
      problems: [
        { row: 4, column: 'Date' },
        { row: 4, column: 'Credit' },
      ],
    });
    expect(JSON.stringify(body)).not.toContain('SECRET');
    expect(await lineCount()).toBe(0);
    // Left out by hand, the rest goes in.
    const made = await json<BankStatement>(await importFile(text, { leaveOut: [4] }), 201);
    expect(made).toMatchObject({ linesInFile: 1, linesAdded: 1 });
    await takeBack(made);
    expect(await lineCount()).toBe(0);
  });

  it('RPT-09 remembers the columns chosen for the account', async () => {
    const into = await newAccount('Chosen');
    const chosen = {
      headingRow: 2,
      date: 0,
      amount: null,
      credit: 4,
      debit: 3,
      narration: 2,
      reference: 1,
    };
    const text = file(`${dayFirst(day(0))},REF,WHO,,5`);
    await json(await importFile(text, { columns: chosen }, into), 201);
    const next = await json<StatementPreview>(
      await preview(file(`${dayFirst(day(3))},REF,WHO,,5`), { bankAccountId: into.id }),
    );
    expect(next).toMatchObject({ remembered: true, columns: chosen });
    expect(next.lines[0]).toMatchObject({ narration: 'WHO', reference: 'REF' });
    // Another account of the business has its own.
    expect((await json<StatementPreview>(await preview(text))).columns).not.toEqual(chosen);
  });

  it('RPT-09 the same and an overlapping statement double nothing, two equal transfers both stay', async () => {
    const into = await newAccount('Overlap');
    const same = credit(day(5), 700_000n, 'POS TRF');
    const first = file(credit(day(4), 100n), same, same, credit(day(6), 300n));
    const id = randomUUID();
    const made = await json<BankStatement>(await importFile(first, { id }, into), 201);
    expect(made.linesAdded).toBe(4);
    // Sent twice by a bad connection.
    await json(await importFile(first, { id }, into), 201);
    expect(await lineCount(into.id)).toBe(4);

    // The days at both edges may have been cut short: the person is asked about those and no others.
    const again = await json<StatementPreview>(await preview(first, { bankAccountId: into.id }));
    expect(again.summary).toMatchObject({ added: 0, known: 2 });
    expect(again.unsure.map(({ row, least, most }) => [row, least, most])).toEqual([
      [3, 0, 1],
      [6, 0, 1],
    ]);
    expect((await json<{ code: string }>(await importFile(first, {}, into), 409)).code).toBe(
      'LINES_UNSURE',
    );
    const none = again.unsure.map(({ row }) => ({ row, add: 0 }));
    const third = await json<BankStatement>(
      await importFile(first, { decisions: none }, into),
      201,
    );
    expect(third.linesAdded).toBe(0);
    expect(await lineCount(into.id)).toBe(4);

    // A longer one that starts inside: the last day of the first is completed, and nothing is asked.
    const longer = file(same, credit(day(6), 300n), credit(day(6), 300n), credit(day(8), 900n));
    const next = await json<StatementPreview>(await preview(longer, { bankAccountId: into.id }));
    expect([next.summary!.added, next.summary!.known, next.unsure]).toEqual([2, 2, []]);
    await json(await importFile(longer, {}, into), 201);
    expect(await lineCount(into.id)).toBe(6);
  });

  it('RPT-09 two imports of a statement at once do not double it', async () => {
    const into = await newAccount('Twice');
    const text = file(credit(day(1), 100n), credit(day(2), 200n), credit(day(3), 300n));
    const answers = await Promise.all([importFile(text, {}, into), importFile(text, {}, into)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(await lineCount(into.id)).toBe(3);
  });

  it('RPT-09 refuses a file that is too large, an Excel file and an archived account', async () => {
    const large = file(credit(day(0), 100n, 'x'.repeat(1_500_000)));
    expect((await json<{ code: string }>(await preview(large), 400)).code).toBe('FILE_TOO_LARGE');
    expect((await json<{ code: string }>(await preview('PK\u0003\u0004'), 400)).code).toBe(
      'NOT_CSV',
    );
    const old = await newAccount('Closed');
    await json(await owner.patch(`/bank/accounts/${old.id}`, { archived: true }));
    expect((await importFile(file(credit(day(0), 100n)), {}, old)).status).toBe(409);
  });

  it('RPT-09 keeps what the lines say out of the audit log', async () => {
    const made = await json<BankStatement>(
      await importFile(file(credit(day(2), 123_456_700n, 'MRS SECRET'))),
      201,
    );
    const audit = await rows<{ action: string; whole: string }>(
      `SELECT action, a::text AS whole FROM audit_log a WHERE tenant_id = $1 AND entity_id = $2`,
      [made.id],
    );
    expect(audit.map((entry) => entry.action)).toEqual(['bank_statement.import']);
    expect(audit[0]!.whole).not.toContain('SECRET');
    expect(audit[0]!.whole).not.toContain('123456700');
    await takeBack(made);
    expect(
      (await owner.post(`/bank/statements/${made.id}/reversal`, { reason: 'Again' })).status,
    ).toBe(409);
  });
});

describe('RPT-09 BR-SHF-10 matching transfers with the bank', () => {
  // The statements of the tests above would be lines here.
  beforeAll(async () => {
    for (const each of await json<BankStatement[]>(await owner.get('/bank/statements')))
      if (!each.reversal) await takeBack(each);
  });
  interface Transfer {
    kind: string;
    id: string;
    day: string;
    amount: string;
  }
  /** Straight from the tables: sales and shop payments by transfer that were not voided, by the day in Lagos. */
  const recorded = () =>
    rows<Transfer>(
      `SELECT 'fuel_sale' AS kind, s.id, to_char(s.sold_at AT TIME ZONE 'Africa/Lagos', 'YYYY-MM-DD') AS day,
              s.amount_kobo::text AS amount
         FROM fuel_sales s
        WHERE s.tenant_id = $1 AND s.method = 'transfer'
          AND NOT EXISTS (SELECT 1 FROM fuel_sale_voids v WHERE v.sale_id = s.id)
       UNION ALL
       SELECT 'shop_payment', p.id, to_char(s.sold_at AT TIME ZONE 'Africa/Lagos', 'YYYY-MM-DD'), p.amount_kobo::text
         FROM mart_sale_payments p JOIN mart_sales s ON s.id = p.sale_id
        WHERE p.tenant_id = $1 AND p.method = 'transfer'
          AND NOT EXISTS (SELECT 1 FROM mart_sale_voids v WHERE v.sale_id = s.id)
       ORDER BY day, id`,
    );
  const figures = async () => {
    const page = await json<LodgementsPage>(
      await owner.get(`/bank/lodgements?from=${month.from}&to=${month.to}`),
    );
    const counts = await rows(
      `SELECT id, variance_kobo::text FROM shift_declarations WHERE tenant_id = $1 ORDER BY id`,
    );
    return JSON.stringify([page.days, counts]);
  };
  /**
   * A transfer with no other of its amount in the month, so what fits it is plain. Not on the last day: the bank's line
   * of the day after would be outside the month that is asked for.
   */
  const lonely = (all: Transfer[], kind: string, skip = 0) =>
    all.filter(
      (each) =>
        each.kind === kind &&
        month.from <= each.day &&
        each.day < month.to &&
        all.filter((other) => other.amount === each.amount).length === 1,
    )[skip]!;

  it('RPT-09 BR-SHF-10 suggests what fits, a person confirms all at once, and no figure of a shift or till moves', async () => {
    const before = await figures();
    const all = await recorded();
    const start = await matching();
    const single = start.recordedOnly.filter((record) => record.kind !== 'shift_total');
    expect(single.map((each) => each.id).sort()).toEqual(
      all
        .filter((each) => month.from <= each.day && each.day <= month.to)
        .map((each) => each.id)
        .sort(),
    );
    expect(start.recordedOnly.every((record) => !record.covered)).toBe(true);

    const fuel = lonely(all, 'fuel_sale');
    const other = lonely(all, 'fuel_sale', 1);
    const next = new Date(Date.parse(other.day) + 86_400_000).toISOString().slice(0, 10);
    const made = await json<BankStatement>(
      await importFile(
        file(
          credit(fuel.day, BigInt(fuel.amount), 'MRS SECRET'),
          credit(next, BigInt(other.amount)),
          credit(day(3), 77n, 'UNKNOWN'),
          `${dayFirst(day(3))},CHARGES,,50,`,
        ),
      ),
      201,
    );
    const page = await matching();
    expect(page.suggested.map(({ record, line }) => [record.id, line.amountKobo]).sort()).toEqual(
      [
        [fuel.id, fuel.amount],
        [other.id, other.amount],
      ].sort(),
    );
    // Money out is no transfer received.
    expect(page.bankOnly.map((line) => line.narration)).toEqual(['UNKNOWN']);
    expect(page.recordedOnly).toHaveLength(start.recordedOnly.length - 2);

    const pairs = page.suggested.map(({ record, line }) => ({
      lineId: line.id,
      kind: record.kind,
      recordId: record.id,
    }));
    await json(await match(...pairs), 204);
    const after = await matching();
    expect([after.suggested.length, after.matched.length]).toEqual([0, 2]);
    expect(await figures()).toBe(before);
    expect((await match(pairs[0]!)).status).toBe(409);
    expect((await owner.post(`/bank/statements/${made.id}/reversal`, { reason: 'x' })).status).toBe(
      409,
    );

    // Undone, both are open again; the match and its undoing stay in the log without the customer's name.
    for (const { id } of after.matched)
      await json(await owner.post(`/bank/matches/${id}/undo`), 204);
    expect((await owner.post(`/bank/matches/${after.matched[0]!.id}/undo`)).status).toBe(409);
    expect((await matching()).suggested).toHaveLength(2);
    const audit = await rows<{ action: string; whole: string }>(
      `SELECT action, a::text AS whole FROM audit_log a WHERE tenant_id = $1 AND entity_id = $2`,
      [after.matched[0]!.id],
    );
    expect(audit.map((entry) => entry.action).sort()).toEqual([
      'bank_match.make',
      'bank_match.undo',
    ]);
    expect(audit.map((entry) => entry.whole).join()).not.toContain('SECRET');
    await takeBack(made);
    expect((await matching()).bankOnly).toEqual([]);
  });

  it('RPT-09 with several that fit nothing is suggested, and the person picks', async () => {
    const all = await recorded();
    const shop = lonely(all, 'shop_payment') ?? lonely(all, 'fuel_sale');
    const line = credit(shop.day, BigInt(shop.amount));
    const made = await json<BankStatement>(await importFile(file(line, line)), 201);
    const page = await matching();
    expect(page.suggested).toEqual([]);
    const record = page.recordedOnly.find((each) => each.id === shop.id)!;
    expect(record.mayBe).toHaveLength(2);
    expect(record.covered).toBe(true);
    // The records a line may be come with the page, and the whole number of each list.
    expect(page.choices.map((each) => each.id)).toContain(shop.id);
    expect(page.counts).toEqual({
      suggested: 0,
      recordedOnly: page.recordedOnly.length,
      bankOnly: 2,
      matched: 0,
    });
    expect(page.bankOnly.map((each) => each.mayBe)).toEqual([
      [`${shop.kind}:${shop.id}`],
      [`${shop.kind}:${shop.id}`],
    ]);
    const pair = (lineId: string) => ({ lineId, kind: shop.kind, recordId: shop.id });
    // Both at once: one transfer has one line, and nothing is kept of a refused request.
    expect((await match(pair(record.mayBe[0]!), pair(record.mayBe[1]!))).status).toBe(409);
    expect((await matching()).matched).toEqual([]);
    const answers = await Promise.all(record.mayBe.map((id) => match(pair(id))));
    expect(answers.map((answer) => answer.status).sort()).toEqual([204, 409]);
    const { matched, bankOnly } = await matching();
    expect([matched.length, bankOnly.length, bankOnly[0]!.mayBe]).toEqual([1, 1, []]);
    await json(await owner.post(`/bank/matches/${matched[0]!.id}/undo`), 204);
    await takeBack(made);
  });

  it('RPT-09 SHF-07 the transfers of a shift recorded as totals take several lines, up to the total', async () => {
    const start = await matching();
    const total = start.recordedOnly.find((record) => record.kind === 'shift_total')!;
    const amount = BigInt(total.amountKobo);
    const made = await json<BankStatement>(
      await importFile(
        file(credit(total.day, 101n), credit(total.day, amount - 101n), credit(total.day, amount)),
      ),
      201,
    );
    const lines = (await matching()).bankOnly.concat(
      (await matching()).suggested.map(({ line }) => line as never),
    );
    const lineOf = (kobo: bigint) => lines.find((line) => line.amountKobo === kobo.toString())!.id;
    const pair = (kobo: bigint) => ({
      lineId: lineOf(kobo),
      kind: 'shift_total',
      recordId: total.id,
    });
    await json(await match(pair(101n)), 204);
    const part = (await matching()).recordedOnly
      .concat((await matching()).suggested.map(({ record }) => record as never))
      .find((record) => record.id === total.id)!;
    expect(part.openKobo).toBe((amount - 101n).toString());
    expect((await json<{ code: string }>(await match(pair(amount)), 409)).code).toBe(
      'AMOUNTS_DIFFER',
    );
    await json(await match(pair(amount - 101n)), 204);
    const { matched } = await matching();
    expect(matched).toHaveLength(2);
    for (const { id } of matched) await json(await owner.post(`/bank/matches/${id}/undo`), 204);
    await takeBack(made);
  });
});

describe('RPT-09 who sees the bank’s lines', () => {
  it('RPT-09 a manager gets no statement, line or match, and changes none', async () => {
    const manager = month.managerWeb;
    const made = await json<BankStatement>(
      await importFile(file(credit(day(0), 999n, 'MRS SECRET'))),
      201,
    );
    const answers = [
      await manager.get('/bank/statements'),
      await manager.get(`/bank/matches?from=${day(0)}&to=${day(0)}`),
      await preview(file(credit(day(0), 999n)), {}, manager),
      await manager.post('/bank/statements', {}),
      await manager.post(`/bank/statements/${made.id}/reversal`, { reason: 'x' }),
      await manager.post('/bank/matches', { pairs: [] }),
      await manager.post(`/bank/matches/${randomUUID()}/undo`),
    ];
    expect(answers.map((answer) => answer.status)).toEqual(answers.map(() => 403));
  });

  // Last: it changes the manager's role.
  it('RPT-09 an accountant of the business sees them, one of a single station does not', async () => {
    const as = async (role: string, stationId: string | null) => {
      await rows(
        `UPDATE role_assignments SET role = $2, station_id = $3 WHERE tenant_id = $1 AND membership_id = $4`,
        [role, stationId, month.world.manager.membershipId],
      );
      return signIn(baseUrl, month.world.manager.email, month.world.tenantId);
    };
    expect((await (await as('accountant', null)).get('/bank/statements')).status).toBe(200);
    const one = await as('accountant', month.world.stationId);
    expect((await one.get('/bank/statements')).status).toBe(403);
    expect((await one.get(`/bank/matches?from=${day(0)}&to=${day(0)}`)).status).toBe(403);
  });
});
