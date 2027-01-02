// RPT-09 (P1.7): the cash taken to the bank, over the seeded month, whose cash to lodge and card difference of each day
// are kept by hand beside the uploads.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type {
  BankAccount,
  DocumentList,
  DocumentUpload,
  LodgementsPage,
  ReportDocument,
  ReportListItem,
} from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { bootApp, signIn, type ApiClient } from '../support/world.js';
import { planWith } from '../support/billing.js';
import { seedMonth, type SeededMonth } from '../reports/seeded-month.js';

let app: INestApplication;
let baseUrl: string;
let month: SeededMonth;
let owner: ApiClient;
let manager: ApiClient;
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

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  month = await seedMonth(baseUrl, inject('testDatabase').adminUrl);
  await month.arriveLate();
  owner = month.owner;
  manager = month.managerWeb;
  account = await json<BankAccount>(
    await owner.post('/bank/accounts', { bankName: 'Zenith', name: 'Main', lastDigits: '4321' }),
    201,
  );
}, 90_000);
afterAll(() => app?.close());

const pageOf = async (from: string, to: string, client = owner) =>
  json<LodgementsPage>(
    await client.get(`/bank/lodgements?from=${from}&to=${to}&stationId=${month.world.stationId}`),
  );
const report = async (key: string, from: string, to: string, client = owner) =>
  json<ReportDocument>(
    await client.get(`/reports/${key}?from=${from}&to=${to}&stationId=${month.world.stationId}`),
  );
const input = (amountKobo: bigint, days: string[], more: object = {}) => ({
  id: randomUUID(),
  stationId: month.world.stationId,
  bankAccountId: account.id,
  amountKobo: amountKobo.toString(),
  reference: `T${randomUUID().slice(0, 8)}`,
  lodgedOn: month.to,
  tradingDays: days,
  ...more,
});
const lodge = (body: object, client = owner) => client.post('/bank/lodgements', body);
const refused = async (body: object) => (await json<{ code: string }>(await lodge(body), 409)).code;
const book = (index: number) => month.book[index]!;
const dayIn = (page: LodgementsPage, tradingDay: string) =>
  page.days.find((day) => day.tradingDay === tradingDay)!;
const reverse = (id: string, reason = 'Typed wrong') =>
  owner.post(`/bank/lodgements/${id}/reversal`, { reason });

describe('RPT-09 cash to lodge and lodged', () => {
  it('RPT-09 each day of the month has to lodge what its shifts and tills counted, to the kobo', async () => {
    const { days } = await pageOf(month.from, month.to);
    expect(days.map((day) => [day.tradingDay, BigInt(day.toLodgeKobo ?? 0)])).toEqual(
      month.book.map((day) => [day.tradingDay, day.toLodgeKobo]),
    );
    // Nobody recorded a lodgement yet, so there is no running total, and no shortage of cash from before.
    for (const [i, day] of days.entries())
      expect([day.differenceKobo, day.runningKobo]).toEqual([
        (-month.book[i]!.toLodgeKobo).toString(),
        null,
      ]);
  });

  it('RPT-09 the running total is the same on a day whatever dates are picked, with what was brought forward', async () => {
    const setStart = (startDay: string | null, client = owner) =>
      client.request('PUT', '/bank/lodgements/start', {
        stationId: month.world.stationId,
        startDay,
      });
    await json(await setStart(month.from), 204);
    const whole = await pageOf(month.from, month.to);
    expect(whole.starts).toEqual([
      {
        stationId: month.world.stationId,
        startDay: month.from,
        setDay: month.from,
        broughtForwardKobo: null,
      },
    ]);
    // What the database adds up before the period is what the days show one by one, from every first day.
    for (let first = 1; first < whole.days.length; first++) {
      const page = await pageOf(whole.days[first]!.tradingDay, month.to);
      expect(page.starts[0]!.broughtForwardKobo).toBe(whole.days[first - 1]!.runningKobo);
      expect(page.days.map((day) => day.runningKobo)).toEqual(
        whole.days.slice(first).map((day) => day.runningKobo),
      );
    }
    const late = await report('cash-lodged', book(4).tradingDay, month.to);
    expect(late.rows[0]).toEqual({
      station: expect.stringMatching(/: brought forward$/),
      running: whole.days[3]!.runningKobo,
    });
    expect(late.rows[1]!.running).toBe(whole.days[4]!.runningKobo);

    // A later start leaves out what came before it.
    await json(await setStart(book(3).tradingDay), 204);
    const moved = await pageOf(month.from, month.to);
    expect(moved.days.slice(0, 4).map((day) => day.runningKobo)).toEqual([
      null,
      null,
      null,
      whole.days[3]!.differenceKobo,
    ]);
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect((await setStart(tomorrow)).status).toBe(409);
    expect((await setStart(month.from, manager)).status).toBe(403);
    expect(
      await rows(
        `SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'settings.lodgements_start'`,
      ),
    ).toHaveLength(2);
    await json(await setStart(null), 204);
    expect((await pageOf(month.from, month.to)).starts[0]!.startDay).toBeNull();
  });

  it('RPT-09 one lodgement covers several days, several lodgements one day, and the running total follows', async () => {
    const [first, second, third] = [book(0), book(1), book(2)];
    const both = first.toLodgeKobo + second.toLodgeKobo;
    // Three days' slip that is ₦1,000 short of the first two: the third gets nothing.
    await json(
      await lodge(input(both - 100_000n, [third.tradingDay, first.tradingDay, second.tradingDay])),
      204,
    );
    let page = await pageOf(first.tradingDay, third.tradingDay);
    expect(page.days.map((day) => day.differenceKobo)).toEqual([
      '0',
      '-100000',
      (-third.toLodgeKobo).toString(),
    ]);
    // The rest of the second day, with the third day on its own slip, ₦500 over.
    await json(await lodge(input(100_000n, [second.tradingDay])), 204);
    await json(await lodge(input(third.toLodgeKobo + 50_000n, [third.tradingDay])), 204);
    page = await pageOf(first.tradingDay, third.tradingDay);
    expect(page.days.map((day) => day.differenceKobo)).toEqual(['0', '0', '50000']);
    expect(page.days.map((day) => day.runningKobo)).toEqual(['0', '0', '50000']);
    expect(page.lodgements).toHaveLength(3);

    // The report shows the same figures.
    const { rows: lines, totals } = await report('cash-lodged', first.tradingDay, third.tradingDay);
    expect(lines.map((line) => [line.toLodge, line.lodged, line.difference, line.running])).toEqual(
      page.days.map((day) => [
        day.toLodgeKobo,
        day.lodgedKobo,
        day.differenceKobo,
        day.runningKobo,
      ]),
    );
    expect(totals).toMatchObject({
      toLodge: (both + third.toLodgeKobo).toString(),
      difference: '50000',
    });
  });

  it('RPT-09 a wrong lodgement is reversed with a reason, once, and counts nowhere', async () => {
    const day = book(5).tradingDay;
    const wrong = input(700_000n, [day]);
    await json(await lodge(wrong), 204);
    expect(dayIn(await pageOf(day, day), day).lodgedKobo).toBe('700000');
    expect((await reverse(wrong.id, '  ')).status).toBe(400);
    const brought = async () =>
      BigInt((await pageOf(month.to, month.to)).starts[0]!.broughtForwardKobo!);
    const before = await brought();
    await json(await reverse(wrong.id, 'Wrong station'), 204);
    expect(before - (await brought())).toBe(700_000n);
    expect((await reverse(wrong.id)).status).toBe(409);
    const page = await pageOf(day, day);
    expect(dayIn(page, day).lodgedKobo).toBe('0');
    expect(page.lodgements[0]).toMatchObject({
      id: wrong.id,
      reversal: { reason: 'Wrong station', by: month.world.owner.name },
    });
    // The same slip can be recorded again, right this time.
    await json(await lodge({ ...wrong, id: randomUUID() }), 204);
    const audit = await rows<{ action: string }>(
      'SELECT action FROM audit_log WHERE tenant_id = $1 AND entity_id = $2',
      [wrong.id],
    );
    expect(audit.map((entry) => entry.action).sort()).toEqual([
      'lodgement.record',
      'lodgement.reverse',
    ]);
  });

  it('RPT-09 a retry is the same lodgement, and the same slip typed twice is refused', async () => {
    const day = book(6).tradingDay;
    const one = input(300_000n, [day], { reference: 'Teller 88' });
    await json(await lodge(one), 204);
    await json(await lodge(one), 204);
    expect(await refused({ ...one, id: randomUUID(), reference: 'TELLER 88' })).toBe(
      'LODGEMENT_KNOWN',
    );
    expect(dayIn(await pageOf(day, day), day).lodgedKobo).toBe('300000');
  });

  it('RPT-09 two lodgements sent at once do not fill the same day twice', async () => {
    const [a, b] = [book(7), book(8)];
    const days = [a.tradingDay, b.tradingDay];
    const answers = await Promise.all([
      lodge(input(a.toLodgeKobo, days)),
      lodge(input(b.toLodgeKobo, days)),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([204, 204]);
    const page = await pageOf(a.tradingDay, b.tradingDay);
    expect(page.days.map((day) => day.differenceKobo)).toEqual(['0', '0']);
  });

  it('RPT-09 refuses days that have not been, an archived account and bad amounts', async () => {
    const day = book(9).tradingDay;
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect(await refused(input(100n, [day], { lodgedOn: tomorrow }))).toBe('LODGED_AHEAD');
    expect(
      await refused(input(100n, [book(10).tradingDay], { lodgedOn: book(9).tradingDay })),
    ).toBe('DAY_AFTER_LODGED');
    for (const bad of [
      { amountKobo: '0' },
      { amountKobo: '-5' },
      { amountKobo: '10.5' },
      { tradingDays: [] },
      { tradingDays: [day, day] },
      { reference: ' ' },
    ])
      expect((await lodge(input(100n, [day], bad))).status).toBe(400);
    const old = await json<BankAccount>(
      await owner.post('/bank/accounts', { bankName: 'GTB', name: 'Old' }),
      201,
    );
    expect((await owner.post('/bank/accounts', { bankName: 'gtb', name: 'OLD' })).status).toBe(409);
    await json(await owner.patch(`/bank/accounts/${old.id}`, { archived: true }));
    expect(await refused(input(100n, [day], { bankAccountId: old.id }))).toBe('ACCOUNT_ARCHIVED');
    expect(dayIn(await pageOf(day, day), day).lodgedKobo).toBe('0');
  });

  it('RPT-09 NFR-22 keeps a photo of the slip, which the manager of the station can open', async () => {
    const day = book(11).tradingDay;
    const one = input(200_000n, [day]);
    await json(await lodge(one), 204);
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const photo = {
      id: randomUUID(),
      docType: 'lodgement_slip',
      entityId: one.id,
      nozzleId: null,
      contentType: 'image/jpeg',
      sizeBytes: bytes.length,
    };
    expect((await manager.post('/documents/uploads', photo)).status).toBe(404);
    const link = await json<DocumentUpload>(await owner.post('/documents/uploads', photo));
    if (link.status !== 'upload') throw new Error('No link');
    await fetch(link.uploadUrl, { method: 'PUT', headers: link.headers, body: bytes });
    await json(await owner.post('/documents/stored', photo), 204);
    const { documents } = await json<DocumentList>(
      await manager.get(`/documents?docType=lodgement_slip&entityId=${one.id}`),
    );
    expect(documents).toHaveLength(1);
    expect((await pageOf(day, day)).lodgements[0]!.hasSlip).toBe(true);
  });
});

describe('RPT-09 who records and who sees', () => {
  it('RPT-09 a manager sees their own station and records nothing', async () => {
    const day = book(0).tradingDay;
    expect((await pageOf(day, day, manager)).days).toHaveLength(1);
    // Without a station, only their own.
    const all = await json<LodgementsPage>(
      await manager.get(`/bank/lodgements?from=${day}&to=${day}`),
    );
    expect(new Set(all.days.map((each) => each.stationId))).toEqual(
      new Set([month.world.stationId]),
    );
    expect(
      (
        await manager.get(
          `/bank/lodgements?from=${day}&to=${day}&stationId=${month.world.otherStationId}`,
        )
      ).status,
    ).toBe(404);
    expect((await lodge(input(100n, [day]), manager)).status).toBe(403);
    expect((await manager.get('/bank/accounts')).status).toBe(403);
    expect((await manager.post('/bank/accounts', { bankName: 'B', name: 'M' })).status).toBe(403);
    const [{ id } = { id: '' }] = await rows<{ id: string }>(
      'SELECT id FROM lodgements WHERE tenant_id = $1 LIMIT 1',
    );
    expect((await manager.post(`/bank/lodgements/${id}/reversal`, { reason: 'x' })).status).toBe(
      403,
    );
  });

  it('RPT-09 BR-SHF-09 the card report sets the terminals’ totals beside the card sales of each day', async () => {
    const { rows: lines, totals } = await report('card-check', month.from, month.to);
    const text = (value: bigint | null) => value?.toString() ?? null;
    expect(lines.map((line) => [line.day, line.difference])).toEqual(
      month.book.map((day) => [day.tradingDay, text(day.cardDifferenceKobo)]),
    );
    expect(lines.map((line) => line.sales)).toEqual(
      month.book.map((day) =>
        (day.fuelPaid.card + day.shopPaid.card - day.shopRefunded.card).toString(),
      ),
    );
    for (const line of lines) {
      expect(BigInt(line.sales!)).toBe(BigInt(line.checked ?? 0) + BigInt(line.unchecked!));
      // Nothing checked is not recorded, never ₦0.00.
      expect(line.checked === null).toBe(line.difference === null);
      if (line.difference !== null)
        expect(BigInt(line.terminals!) - BigInt(line.checked!)).toBe(BigInt(line.difference!));
    }
    expect(totals!.sales).toBe(
      lines.reduce((sum, line) => sum + BigInt(line.sales!), 0n).toString(),
    );
  });

  it('BR-SUB-09 with every feature gone from the plan, the banking can be read and exported, and nothing new recorded', async () => {
    const days = `from=${month.from}&to=${month.to}`;
    const query = `${days}&stationId=${month.world.stationId}`;
    const before = [
      await pageOf(month.from, month.to),
      await report('cash-lodged', month.from, month.to),
    ];
    const listed = async () =>
      (await json<ReportListItem[]>(await owner.get('/reports'))).map((each) => each.key);
    const reports = await listed();
    const adminUrl = inject('testDatabase').adminUrl;
    const [had] = await rows<{ id: string }>(
      'SELECT plan_version_id AS id FROM subscriptions WHERE tenant_id = $1',
    );
    await planWith(adminUrl, month.world.tenantId, {});
    try {
      const after = [
        await pageOf(month.from, month.to),
        await report('cash-lodged', month.from, month.to),
      ];
      expect((after[0] as LodgementsPage).days).toEqual((before[0] as LodgementsPage).days);
      expect((after[1] as ReportDocument).rows).toEqual((before[1] as ReportDocument).rows);
      expect(await listed()).toEqual(reports);
      for (const format of ['xlsx', 'pdf'])
        expect(
          (await owner.get(`/reports/cash-lodged/export?${query}&format=${format}`)).status,
        ).toBe(200);
      for (const path of ['/bank/accounts', `/bank/matches?${days}`, '/bank/statements'])
        expect([path, (await owner.get(path)).status]).toEqual([path, 200]);

      const taken = [
        await lodge(input(100n, [book(0).tradingDay])),
        await owner.post('/bank/accounts', { bankName: 'GTB', name: 'New', lastDigits: '1111' }),
      ];
      for (const response of taken)
        expect(await json(response, 403)).toMatchObject({
          code: 'FEATURE_NOT_IN_PLAN',
          message: 'Your plan does not include Fuel shifts or Mart till.',
        });
    } finally {
      await rows('UPDATE subscriptions SET plan_version_id = $2 WHERE tenant_id = $1', [had!.id]);
    }
  });

  // Last: it changes the manager's role.
  it('RPT-09 a storekeeper sees neither the page nor the reports', async () => {
    await rows(
      `UPDATE role_assignments SET role = 'storekeeper' WHERE tenant_id = $1 AND membership_id = $2`,
      [month.world.manager.membershipId],
    );
    const store = await signIn(baseUrl, month.world.manager.email, month.world.tenantId);
    const day = book(0).tradingDay;
    expect((await store.get(`/bank/lodgements?from=${day}&to=${day}`)).status).toBe(403);
    const list = await json<ReportListItem[]>(await store.get('/reports'));
    expect(list.map((each) => each.key)).not.toContain('cash-lodged');
    for (const key of ['cash-lodged', 'card-check'])
      expect(
        (
          await store.get(
            `/reports/${key}?from=${day}&to=${day}&stationId=${month.world.stationId}`,
          )
        ).status,
      ).toBe(403);
  });
});
