// RPT-13, NFR-15 (P1.7): one place adds a day up. Over a month with late uploads, reopened shifts, recounts, returns,
// expenses decided later and a price change inside a shift, the shift reports, the tills, the daily figures, Home and
// the reports with their exports agree to the kobo and the millilitre, each day and the whole month.
import { strFromU8, unzipSync } from 'fflate';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  reportTables,
  type Overview,
  type OverviewTrend,
  type ReportColumnType,
  type ReportDocument,
  type ReportListItem,
  type ShiftDay,
  type TillDetail,
  type TillSummary,
} from '@dip-ledger/contracts';
import type { TenantDatabase } from '@dip-ledger/db';
import {
  addDayFigures,
  changeInTenths,
  dayPaid,
  weekBefore,
  type DayFigures,
} from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../../src/database/database.module.js';
import { dailyFigures } from '../../src/reports/daily-figures.js';
import { bootApp } from '../support/world.js';
import { seedMonth, type BookDay, type SeededMonth } from './seeded-month.js';

let app: INestApplication;
let month: SeededMonth;
/** The late day's figures before its records arrived. */
let beforeLate: DayFigures;
let figures: Map<string, DayFigures>;

const json = async <T>(response: Response) => {
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};
const sum = (values: readonly (bigint | string | null)[]) =>
  values.reduce<bigint>((total, value) => total + BigInt(value ?? 0), 0n);

const read = (from: string, to: string) =>
  app
    .get<TenantDatabase>(TENANT_DATABASE)
    .withTenant({ tenantId: month.world.tenantId, userId: month.world.owner.userId }, (tx) =>
      dailyFigures(tx, { stationIds: [month.world.stationId], byCategory: true, from, to }),
    );

beforeAll(async () => {
  const booted = await bootApp();
  app = booted.app;
  month = await seedMonth(booted.baseUrl, inject('testDatabase').adminUrl);
  beforeLate = (await read(month.lateDay, month.lateDay))[0]!.figures;
  await month.arriveLate();
  figures = new Map((await read(month.from, month.to)).map((day) => [day.tradingDay, day.figures]));
}, 90_000);
afterAll(() => app?.close());

const dsr = (day: string) =>
  `/reports/daily-sales?stationId=${month.world.stationId}&from=${day}&to=${day}`;

/** The daily figures in the book's words. */
function asBook(tradingDay: string, day: DayFigures): BookDay {
  const fuel = (key: 'PMS' | 'AGO' | 'LPG') => {
    const line = day.fuel.fuels.find((each) => each.productId === month.products[key]);
    return { soldMilli: line?.soldMilli ?? 0n, valueKobo: line?.valueKobo ?? 0n };
  };
  const { cashKobo: cash, cardKobo: card, transferKobo: transfer } = day.fuel.paid;
  return {
    tradingDay,
    fuels: { PMS: fuel('PMS'), AGO: fuel('AGO'), LPG: fuel('LPG') },
    testedMilli: sum(day.nozzles.map((nozzle) => nozzle.testedMilli)),
    fuelPaid: { cash, card, transfer },
    shopPaid: {
      cash: day.shop.paid.cash + day.shop.returnsKobo,
      card: day.shop.paid.card,
      transfer: day.shop.paid.transfer,
    },
    shopRefunded: { cash: day.shop.returnsKobo, card: 0n, transfer: 0n },
    shiftDifferenceKobo: day.fuel.cashDifferenceKobo,
    tillDifferenceKobo: day.shop.cashDifferenceKobo,
    cardDifferenceKobo: day.card.differenceKobo,
    expenses: {
      approved: day.expenses.approved.kobo,
      pending: day.expenses.pending.kobo,
      rejected: day.expenses.rejected.kobo,
    },
    cashExpensesPaidKobo: day.lodge.cashExpensesPaidKobo,
    toLodgeKobo: day.lodge.toLodgeKobo,
  };
}

/** The cells of an Excel file's sheet, as text, by row and column. */
function cellsOf(bytes: Uint8Array): string[][] {
  const files = unzipSync(bytes);
  const plain = (xml: string) =>
    [...xml.matchAll(/<t[^>]*>([^<]*)<\/t>/g)]
      .map((each) => each[1])
      .join('')
      .replace(/&(lt|gt|quot|apos|amp);/g, (_, name: string) => ENTITIES[name]!);
  const strings = strFromU8(files['xl/sharedStrings.xml']!).split('<si>').slice(1).map(plain);
  return [
    ...strFromU8(files['xl/worksheets/sheet1.xml']!).matchAll(/<row [^>]*?(?:\/>|>(.*?)<\/row>)/gs),
  ].map(([, row = '']) => {
    const cells: string[] = [];
    for (const [, column, more, value] of row.matchAll(/<c r="([A-Z])\d+"([^>]*)><v>([^<]*)<\/v>/g))
      cells[column!.charCodeAt(0) - 65] = more!.includes('t="s"')
        ? strings[Number(value)]!
        : value!;
    return cells;
  });
}
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

/** A figure of the screen as the decimal a spreadsheet should hold: 150050 kobo is 1500.5. */
function inExcel(type: ReportColumnType, value: string | null | undefined): string {
  if (value === null) return 'Not recorded';
  if (value === undefined || type === 'text') return value ?? '';
  // Excel counts days from 30 December 1899.
  if (type === 'day') return String((Date.parse(value) - Date.UTC(1899, 11, 30)) / 86_400_000);
  const places = { count: 0, naira: 2, quantity: 3, share: 4 }[type];
  const digits = value.replace('-', '').padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  const part = digits.slice(digits.length - places).replace(/0+$/, '');
  return `${value.startsWith('-') ? '-' : ''}${whole}${part ? `.${part}` : ''}`;
}

describe('RPT-13 the daily figures of a seeded month', () => {
  it('RPT-13 every day agrees with what was sold and counted, to the kobo and the millilitre', () => {
    expect([...figures].map(([day, each]) => asBook(day, each))).toEqual(month.book);
  });

  it('RPT-13 a day whose records arrive later had no figures before, and has them after', () => {
    expect(beforeLate.shifts).toBe(0);
    expect(beforeLate.fuel.salesKobo).toBe(0n);
    expect(figures.get(month.lateDay)!.fuel.salesKobo).toBeGreaterThan(0n);
  });

  it('RPT-13 the shift reports and the tills of each day add up to its daily figures', async () => {
    for (const [tradingDay, day] of figures) {
      const at = `stationId=${month.world.stationId}&tradingDay=${tradingDay}`;
      const { shifts } = await json<ShiftDay>(await month.owner.get(`/shifts/reports?${at}`));
      const nozzles = shifts.flatMap((shift) => shift.nozzles);
      const counts = shifts.map((shift) => shift.declarations.at(-1)!);
      expect(shifts).toHaveLength(day.shifts);
      expect(day.fuel.salesKobo).toBe(sum(nozzles.map((nozzle) => nozzle.valueKobo)));
      expect(sum(day.products.map((line) => line.soldMilli))).toBe(
        sum(nozzles.map((nozzle) => nozzle.soldMilli)),
      );
      expect(sum(day.products.map((line) => line.testedMilli))).toBe(
        sum(nozzles.map((nozzle) => nozzle.testedMilli)),
      );
      expect(day.fuel.paid.cardKobo).toBe(sum(counts.map((count) => count.cardKobo)));
      expect(day.fuel.paid.transferKobo).toBe(sum(counts.map((count) => count.transferKobo)));
      expect(day.fuel.cashDifferenceKobo).toBe(
        sum(counts.map((count) => count.afterExpenses?.varianceKobo ?? count.varianceKobo)),
      );

      const tills = (await json<TillSummary[]>(await month.owner.get(`/mart/tills?${at}`))).filter(
        (till) => till.tradingDay === tradingDay,
      );
      const marts = tills.filter((till) => !till.shiftId);
      expect(tills).toHaveLength(day.shop.tills);
      expect(day.shop.salesKobo).toBe(sum(tills.map((till) => till.salesKobo)));
      expect(day.shop.cashDifferenceKobo).toBe(
        sum(marts.map(({ count }) => count!.afterExpenses?.varianceKobo ?? count!.varianceKobo)),
      );
      const details = await Promise.all(
        tills.map(async (till) =>
          json<TillDetail>(await month.owner.get(`/mart/tills/${till.id}`)),
        ),
      );
      expect(day.shop.returnsKobo).toBe(sum(details.map((till) => till.returnsKobo)));

      // BR-MRT-04, BR-SHF-06: what was counted, less the floats that stay; the expenses are already out of it.
      expect(day.lodge.toLodgeKobo).toBe(
        sum(counts.map((count) => count.declaredCashKobo)) +
          sum(marts.map(({ count }) => count!.declaredCashKobo)) -
          sum(marts.map((till) => till.openingFloatKobo)),
      );
      expect(day.lodge.cashExpensesPaidKobo).toBe(
        sum(shifts.map((shift) => shift.expenses!.approvedKobo)) +
          sum(marts.map((till) => till.expenses!.approvedKobo)),
      );
    }
  });

  it('RPT-13 RPT-01 Home shows the daily figures of each day', async () => {
    for (const [tradingDay, day] of figures) {
      const overview = await json<Overview>(
        await month.owner.get(`/overview?tradingDay=${tradingDay}`),
      );
      const { fuel } = day;
      const totals = {
        salesKobo: fuel.salesKobo.toString(),
        cashDifferenceKobo: fuel.cashDifferenceKobo.toString(),
        countedShifts: fuel.countedShifts,
        waitingShifts: fuel.waitingShifts,
        paid: {
          cashKobo: fuel.paid.cashKobo.toString(),
          cardKobo: fuel.paid.cardKobo.toString(),
          transferKobo: fuel.paid.transferKobo.toString(),
        },
      };
      expect(overview.totals).toMatchObject(totals);
      expect(
        overview.stations.find((each) => each.stationId === month.world.stationId)!.totals,
      ).toMatchObject(totals);
      expect(sum(overview.totals.fuels.map((line) => line.soldMilli))).toBe(
        sum(fuel.fuels.map((line) => line.soldMilli)),
      );
      expect(sum(overview.shifts.map((shift) => shift.varianceKobo))).toBe(fuel.cashDifferenceKobo);
      // RPT-01, part B: the rest of the day, from the book kept by hand.
      const book = month.book.find((each) => each.tradingDay === tradingDay)!;
      expect(overview.figures).toMatchObject({
        shopKobo: (
          sum(Object.values(book.shopPaid)) - sum(Object.values(book.shopRefunded))
        ).toString(),
        cashDifferenceKobo:
          fuel.countedShifts + day.shop.countedTills === 0
            ? null
            : (book.shiftDifferenceKobo + book.tillDifferenceKobo).toString(),
        cardDifferenceKobo: book.cardDifferenceKobo?.toString() ?? null,
        expenses: {
          // Without an expense of any state there is nothing recorded, which is not ₦0.
          approvedKobo:
            sum(Object.values(book.expenses)) === 0n ? null : book.expenses.approved.toString(),
          pendingKobo: book.expenses.pending.toString(),
        },
        toLodgeKobo: book.toLodgeKobo.toString(),
      });
      expect(overview.stations[0]!.figures).toEqual(overview.figures);
    }
  });

  it('RPT-01 Sales by day tells a day with no shift from a day that sold nothing', async () => {
    const { days } = await json<OverviewTrend>(
      await month.owner.get(`/overview/trend?tradingDay=${month.from}`),
    );
    expect(days.at(-1)!.recorded).toBe(true);
    expect(days.at(-2)).toMatchObject({ recorded: false, total: { valueKobo: '0' } });
  });

  it('RPT-13 RPT-01 Sales by day, the week and last week’s same day are the book’s days', async () => {
    const trend = await json<OverviewTrend>(
      await month.owner.get(`/overview/trend?tradingDay=${month.to}`),
    );
    const book = month.book.slice(-14);
    const value = ({ fuels }: BookDay) => sum(Object.values(fuels).map((each) => each.valueKobo));
    expect(
      trend.days.map(({ tradingDay, pms, ago, other, total }) => ({
        tradingDay,
        pms,
        ago,
        other,
        total,
      })),
    ).toEqual(
      book.map((day) => {
        const { PMS, AGO, LPG } = day.fuels;
        return {
          tradingDay: day.tradingDay,
          pms: { litresMilli: `${PMS.soldMilli}`, valueKobo: `${PMS.valueKobo}` },
          ago: { litresMilli: `${AGO.soldMilli}`, valueKobo: `${AGO.valueKobo}` },
          // LPG is sold by the kilogram: in the value, never in the litres.
          other: { litresMilli: '0', valueKobo: `${LPG.valueKobo}` },
          total: { litresMilli: `${PMS.soldMilli + AGO.soldMilli}`, valueKobo: `${value(day)}` },
        };
      }),
    );
    expect(trend.week).toContainEqual({
      stationId: month.world.stationId,
      name: expect.any(String) as string,
      differenceKobo: sum(
        book.slice(-7).map((day) => day.shiftDifferenceKobo + day.tillDifferenceKobo),
      ).toString(),
    });
    const before = month.book.find((day) => day.tradingDay === weekBefore(month.to))!;
    const change = changeInTenths(value(month.book.at(-1)!), value(before));
    expect(trend.lastWeek).toEqual(
      change === null
        ? null
        : { tradingDay: before.tradingDay, changeTenths: change.toString(), upTo: null },
    );
  });

  it('RPT-13 RPT-07 the payment mix has the same cash, card and transfer, each day and the month', async () => {
    const report = await json<ReportDocument>(
      await month.owner.get(
        `/reports/payment-mix?stationId=${month.world.stationId}&from=${month.from}&to=${month.to}`,
      ),
    );
    expect(
      report.rows.map(({ day, cash, card, transfer }) => ({ day, cash, card, transfer })),
    ).toEqual(
      [...figures].map(([day, each]) => {
        const paid = dayPaid(each);
        return {
          day,
          cash: paid.cash.toString(),
          card: paid.card.toString(),
          transfer: paid.transfer.toString(),
        };
      }),
    );
    const whole = dayPaid(addDayFigures([...figures.values()]));
    expect(report.totals).toMatchObject({
      cash: whole.cash.toString(),
      card: whole.card.toString(),
      transfer: whole.transfer.toString(),
    });
    // One shift is still reopened, and some counts wait for a decision.
    expect(report.notes[0]).toMatch(/^Not final: .*waiting for approval, 1 shift reopened/);
  });

  it('RPT-13 RPT-03 the daily sales report says the same as the daily figures, each day', async () => {
    for (const [tradingDay, day] of figures) {
      const report = await json<ReportDocument>(await month.owner.get(dsr(tradingDay)));
      const table = (title: string) => report.sections!.find((each) => each.title === title)!;
      const text = (value: bigint | null) => value?.toString() ?? null;
      const { fuel, shop, expenses, lodge } = day;
      expect(table('Fuel by nozzle').totals!.value).toBe(text(fuel.salesKobo));
      expect(sum(table('Fuel by nozzle').rows.map((row) => row.sold!))).toBe(
        sum(day.nozzles.map((line) => line.soldMilli)),
      );
      const byPayment = table('Fuel by product and payment').rows;
      const whole = byPayment.filter((row) => row.paid === 'All');
      const parts = byPayment.filter((row) => row.paid !== 'All');
      for (const key of ['sold', 'value'])
        expect(sum(parts.map((row) => row[key]!))).toBe(sum(whole.map((row) => row[key]!)));
      expect(sum(whole.map((row) => row.value!))).toBe(fuel.salesKobo);
      expect(table('How customers paid').rows.map((row) => row.both)).toEqual(
        Object.values(dayPaid(day)).map(String),
      );
      expect(table('Shop sales by category').totals?.net ?? '0').toBe(text(shop.netKobo));
      expect(table('Shifts').totals!.difference).toBe(text(fuel.cashDifferenceKobo));
      expect(table('Shop tills').totals?.difference ?? '0').toBe(text(shop.cashDifferenceKobo));
      expect(table('Card terminals').rows[2]!.amount).toBe(text(day.card.differenceKobo));
      expect(table('Expenses').totals?.approved ?? '0').toBe(text(expenses.approved.kobo));
      // RPT-09: three lines; what was counted in the two tables above is what is lodged.
      const lodged = table('Cash to lodge');
      expect([...lodged.rows.map((row) => row.amount), lodged.totals!.amount]).toEqual(
        [lodge.declaredKobo, lodge.cashExpensesPaidKobo, lodge.toLodgeKobo].map(String),
      );
      expect(
        BigInt(table('Shifts').totals!.declared!) +
          BigInt(table('Shop tills').totals?.declared ?? 0),
      ).toBe(lodge.toLodgeKobo);
    }
  });

  it('RPT-03 the daily sales report shows the pump tests of the day by nozzle, outside the sales', async () => {
    const tested = month.book.filter((day) => day.testedMilli > 0n);
    expect(tested).not.toEqual([]);
    for (const day of [tested[0]!, month.book.find((each) => each.testedMilli === 0n)!]) {
      const report = await json<ReportDocument>(await month.owner.get(dsr(day.tradingDay)));
      const byNozzle = report.sections!.find((each) => each.title === 'Fuel by nozzle')!;
      expect(byNozzle.columns).toContainEqual(
        expect.objectContaining({ key: 'tested', label: 'Pump tests' }),
      );
      expect(sum(byNozzle.rows.map((row) => row.tested!))).toBe(day.testedMilli);
      expect(sum(byNozzle.rows.map((row) => row.sold!))).toBe(
        sum(Object.values(day.fuels).map((fuel) => fuel.soldMilli)),
      );
    }
  });

  it('RPT-03 a shift entered as totals has no payment by nozzle: "Not recorded", never 0', async () => {
    const at = [...figures].find(([, day]) => day.products.some((line) => line.byMethod === null));
    const report = await json<ReportDocument>(await month.owner.get(dsr(at![0])));
    const rows = report.sections!.find(
      (each) => each.title === 'Fuel by product and payment',
    )!.rows;
    expect(rows.some((row) => row.paid === 'Cash' && row.sold === null)).toBe(true);
    expect(rows.some((row) => row.paid === 'Payment not recorded' && row.sold !== '0')).toBe(true);
  });

  it('RPT-03 is of one station and one day, and comes as Excel and PDF', async () => {
    const at = `from=${month.to}&to=${month.to}`;
    const refused = await month.owner.get(`/reports/daily-sales?${at}`);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'ONE_STATION_ONE_DAY' });
    for (const [format, magic] of [
      ['xlsx', 'PK'],
      ['pdf', '%PDF'],
    ] as const) {
      const file = await month.managerWeb.get(
        `/reports/daily-sales/export?stationId=${month.world.stationId}&${at}&format=${format}`,
      );
      expect(file.status).toBe(200);
      expect(Buffer.from(await file.arrayBuffer()).toString('latin1', 0, 4)).toContain(magic);
    }
  });

  it('NFR-15 RPT-13 every line and total of every report is the same in Excel as on the screen', async () => {
    const totals: string[] = [];
    for (const { key, oneDay } of await json<ReportListItem[]>(await month.owner.get('/reports'))) {
      const query = `stationId=${month.world.stationId}&from=${oneDay ? month.lateDay : month.from}&to=${oneDay ? month.lateDay : month.to}`;
      const report = await json<ReportDocument>(await month.owner.get(`/reports/${key}?${query}`));
      const file = await month.owner.get(`/reports/${key}/export?${query}&format=xlsx`);
      expect(file.status).toBe(200);
      const sheet = cellsOf(new Uint8Array(await file.arrayBuffer()));
      let from = 0;
      for (const table of reportTables(report)) {
        const labels = table.columns.map((column) => column.label);
        const head = sheet.findIndex((row, at) => at >= from && row.join('|') === labels.join('|'));
        expect(head, `${key}: ${table.title}`).toBeGreaterThan(-1);
        const lines = [...table.rows, ...(table.totals ? [table.totals] : [])];
        // A table without rows has its sentence in their place.
        const first = head + 1 + (table.rows.length === 0 ? 1 : 0);
        from = first + lines.length;
        expect(
          sheet.slice(first, from).map((row) => labels.map((_, at) => row[at] ?? '')),
          `${key}: ${table.title}`,
        ).toEqual(
          lines.map((line) => table.columns.map(({ key, type }) => inExcel(type, line[key]))),
        );
        if (table.rows.length > 0 && table.totals) totals.push(key);
      }
    }
    // The month has figures and a total in these, so equal is not empty.
    expect(totals).toEqual(
      expect.arrayContaining([
        'attendants',
        'card-check',
        'cash-lodged',
        'daily-sales',
        'gross-margin',
        'payment-mix',
        'shop-sales-by-category',
        'shop-sales-by-item',
        'shop-stock',
      ]),
    );
  });

  it('RPT-13 RPT-06 the attendants’ shifts, sales and differences add up to the month’s', async () => {
    const ask = (client: typeof month.owner, stationId: string) =>
      client.get(`/reports/attendants?stationId=${stationId}&from=${month.from}&to=${month.to}`);
    const report = await json<ReportDocument>(await ask(month.owner, month.world.stationId));
    const whole = addDayFigures([...figures.values()]);
    const litres = whole.products.filter((line) => line.productId !== month.products.LPG);
    expect(report.totals).toMatchObject({
      shifts: String(whole.shifts),
      sales: whole.fuel.salesKobo.toString(),
      litres: sum(litres.map((line) => line.soldMilli)).toString(),
      net: whole.fuel.cashDifferenceKobo.toString(),
    });
    expect(BigInt(report.totals!.short!) + BigInt(report.totals!.over!)).toBe(
      whole.fuel.cashDifferenceKobo,
    );
    for (const key of ['shifts', 'litres', 'sales', 'shortages', 'short', 'over', 'net'])
      expect(sum(report.rows.map((row) => row[key]!))).toBe(BigInt(report.totals![key]!));
    // ROLE-02: a manager sees their own station's attendants only.
    expect((await ask(month.managerWeb, month.world.stationId)).status).toBe(200);
    expect((await ask(month.managerWeb, month.world.otherStationId)).status).toBe(403);
  });

  it('RPT-13 the month added up is its days added up, and every split adds up to its whole', () => {
    const whole = addDayFigures([...figures.values()]);
    const book = (pick: (day: BookDay) => bigint) => sum(month.book.map(pick));
    expect(whole.fuel.salesKobo).toBe(
      book((day) => sum(Object.values(day.fuels).map((fuel) => fuel.valueKobo))),
    );
    expect(whole.lodge.toLodgeKobo).toBe(book((day) => day.toLodgeKobo));
    expect(whole.fuel.cashDifferenceKobo).toBe(book((day) => day.shiftDifferenceKobo));
    for (const day of [...figures.values(), whole]) {
      const { paid } = day.fuel;
      expect(paid.cashKobo + paid.cardKobo + paid.transferKobo).toBe(day.fuel.salesKobo);
      for (const lines of [day.products, day.nozzles]) {
        expect(sum(lines.map((line) => line.valueKobo))).toBe(day.fuel.salesKobo);
        for (const line of lines) {
          const split = Object.values(line.byMethod ?? {});
          expect(sum(split.map((part) => part.soldMilli)) + line.notSplit.soldMilli).toBe(
            line.soldMilli,
          );
          expect(sum(split.map((part) => part.valueKobo)) + line.notSplit.valueKobo).toBe(
            line.valueKobo,
          );
        }
      }
      expect(sum(day.shop.categories.map((each) => each.netKobo))).toBe(day.shop.netKobo);
      const shop = day.shop.paid;
      expect(shop.cash + shop.card + shop.transfer).toBe(day.shop.netKobo);
    }
  });
});
