import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { expenseCategories, inArray, type TenantDatabase } from '@dip-ledger/db';
import {
  DAY_METHODS,
  dayPaid,
  fuelRecorded,
  hasFigures,
  notFinalParts,
  shiftFuel,
  shopRecorded,
  type DayFigures,
  type DayMethod,
} from '@dip-ledger/domain';
import type { ReportColumn, ReportRow, ReportSection } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { expenseFigures } from '../expenses/expense-totals.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { tenantContext } from '../staff/staff-access.js';
import { dailyFigures, figureNames, type StationDayRead } from './daily-figures.js';
import { ReportRegistry, type ReportBody, type ReportContext } from './report-registry.js';

const METHOD_TEXT: Record<DayMethod, string> = { cash: 'Cash', card: 'Card', transfer: 'Transfer' };
const STATUS_TEXT: Record<string, string> = {
  open: 'Open',
  pending_approval: 'Waiting for approval',
  reopened: 'Reopened',
  closed: 'Closed',
};
const LAGOS_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

const column = (key: string, label: string, type: ReportColumn['type'] = 'text'): ReportColumn => ({
  key,
  label,
  type,
});
const naira = (key: string, label: string) => column(key, `${label} (₦)`, 'naira');
const text = (value: bigint | null) => (value === null ? null : value.toString());
/** A figure only when what it is a sum of was recorded: a sum of nothing is not 0. */
const when = (recorded: boolean, value: bigint) => (recorded ? value.toString() : null);

interface Names {
  product(productId: string): { name: string; unit: string };
  category(categoryId: string | null): string;
  person(userId: string): string;
  expense(categoryId: string): string;
}

/**
 * RPT-03 (DSR): one station's trading day, from the daily figures (RPT-13). What a shift cannot give, such as how each
 * nozzle's litres were paid in a shift entered as totals, says "Not recorded", never 0.
 */
@Injectable()
export class DailySalesReport implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'daily-sales',
      title: 'Daily sales report',
      description:
        'One station’s day: fuel by nozzle and payment, shop sales, differences, expenses and cash to lodge.',
      group: 'Sales and cash',
      kind: 'cash',
      features: ['forecourt.shifts', 'mart.pos'],
      oneDay: true,
      build: (context) => this.build(context),
    });
  }

  async build({ auth, stations, to, today }: ReportContext): Promise<ReportBody> {
    const stationId = stations[0]!.id;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const of = { stationIds: [stationId], from: to, to };
      const [day] = await dailyFigures(tx, { ...of, byCategory: true });
      const spent = (await expenseFigures(tx, of)).byCategory;
      const { figures } = day!;
      const about = await figureNames(tx, {
        productIds: figures.nozzles.map(({ productId }) => productId),
        categoryIds: figures.shop.categories.flatMap(({ categoryId }) =>
          categoryId ? [categoryId] : [],
        ),
      });
      const person = await namesOf(
        tx,
        day!.shifts.map(({ attendantId }) => attendantId),
      );
      const kinds = new Map(
        spent.length === 0
          ? []
          : (
              await tx
                .select({ id: expenseCategories.id, name: expenseCategories.name })
                .from(expenseCategories)
                .where(
                  inArray(
                    expenseCategories.id,
                    spent.map(({ categoryId }) => categoryId!),
                  ),
                )
            ).map((row) => [row.id, row.name]),
      );
      const names: Names = {
        product: (id) => about.products.get(id)!,
        category: (id) => (id ? about.categories.get(id)! : 'No category'),
        person: (id) => person(id) ?? 'Unknown',
        expense: (id) => kinds.get(id) ?? 'Unknown',
      };
      const parts = notFinalParts(figures);
      const notes = [
        'A late upload, a reopened shift or an expense decided later can still change this day.',
      ];
      if (parts.length > 0) notes.unshift(`Not final: ${parts.join(', ')}.`);
      else if (to === today)
        notes.unshift('Not final: today is not over, and a late upload can still add to it.');
      return {
        columns: [],
        rows: [],
        totals: null,
        sections: [
          fuelByNozzle(day!, names),
          fuelByPayment(day!, names),
          payments(figures),
          shopByCategory(figures, names),
          shiftsOf(day!, names),
          tillsOf(day!),
          cardTerminals(day!),
          expensesOf(spent, figures, names),
          lodgement(figures),
        ],
        notes,
      };
    });
  }
}

function fuelByNozzle(day: StationDayRead, names: Names): ReportSection {
  // A nozzle only an open shift on totals holds has no reading yet.
  const read = new Set(
    day.shifts
      .filter((shift) => shiftFuel(shift).salesKobo !== null)
      .flatMap((shift) => shift.nozzles.map(({ nozzleId }) => nozzleId)),
  );
  const label = new Map(
    day.shifts.flatMap((shift) =>
      shift.nozzles.map((each) => [each.nozzleId, `${each.pump} ${each.nozzle}`] as const),
    ),
  );
  const rows = day.figures.nozzles
    .map((line): ReportRow => {
      const product = names.product(line.productId);
      const known = read.has(line.nozzleId);
      return {
        nozzle: label.get(line.nozzleId)!,
        product: product.name,
        unit: product.unit,
        sold: known ? text(line.soldMilli) : null,
        value: known ? text(line.valueKobo) : null,
        // A test is recorded when it is made, so an open shift can have one.
        tested: when(known || line.testedMilli !== 0n, line.testedMilli),
      };
    })
    .sort((a, b) => a.product!.localeCompare(b.product!) || a.nozzle!.localeCompare(b.nozzle!));
  return {
    title: 'Fuel by nozzle',
    columns: [
      column('nozzle', 'Nozzle'),
      column('product', 'Product'),
      column('unit', 'Unit'),
      column('sold', 'Sold', 'quantity'),
      naira('value', 'Value'),
      column('tested', 'Pump tests', 'quantity'),
    ],
    rows,
    // Litres and kilograms are not added together: each product's own are in the next table.
    totals:
      rows.length > 0
        ? { nozzle: 'Total', value: when(fuelRecorded(day.figures), day.figures.fuel.salesKobo) }
        : null,
    empty: 'No shift held a nozzle on this day.',
    notes: ['Pump tests were poured back into the tank and are in no sales figure.'],
  };
}

function fuelByPayment({ figures, shifts }: StationDayRead, names: Names): ReportSection {
  // A product only an open shift on totals holds has no figure yet.
  const read = new Set(
    shifts
      .filter((shift) => shiftFuel(shift).salesKobo !== null)
      .flatMap((shift) => shift.nozzles.map(({ productId }) => productId)),
  );
  const rows = [...figures.products]
    .map((line) => ({ line, product: names.product(line.productId) }))
    .sort((a, b) => a.product.name.localeCompare(b.product.name))
    .flatMap(({ line, product }): ReportRow[] => {
      const about = { product: product.name, unit: product.unit };
      const { notSplit } = line;
      const split = DAY_METHODS.map((method): ReportRow => ({
        ...about,
        paid: METHOD_TEXT[method],
        sold: text(line.byMethod?.[method].soldMilli ?? null),
        value: text(line.byMethod?.[method].valueKobo ?? null),
      }));
      return [
        ...split,
        ...(notSplit.soldMilli !== 0n || notSplit.valueKobo !== 0n
          ? [
              {
                ...about,
                paid: 'Payment not recorded',
                sold: text(notSplit.soldMilli),
                value: text(notSplit.valueKobo),
              },
            ]
          : []),
        {
          ...about,
          paid: 'All',
          sold: when(read.has(line.productId), line.soldMilli),
          value: when(read.has(line.productId), line.valueKobo),
        },
      ];
    });
  return {
    title: 'Fuel by product and payment',
    columns: [
      column('product', 'Product'),
      column('paid', 'Paid by'),
      column('unit', 'Unit'),
      column('sold', 'Sold', 'quantity'),
      naira('value', 'Value'),
    ],
    rows,
    totals:
      rows.length > 0
        ? { product: 'Total', value: when(fuelRecorded(figures), figures.fuel.salesKobo) }
        : null,
    empty: 'No fuel was sold on this day.',
    notes: [
      '“Payment not recorded” is what the meters counted beyond the sales entered one by one: a shift entered as totals, or sales nobody entered.',
    ],
  };
}

function payments(figures: DayFigures): ReportSection {
  const { fuel, shop } = figures;
  const ofFuel = {
    cash: fuel.paid.cashKobo,
    card: fuel.paid.cardKobo,
    transfer: fuel.paid.transferKobo,
  };
  const both = dayPaid(figures);
  const [pumps, tills, any] = [fuelRecorded(figures), shopRecorded(figures), hasFigures(figures)];
  return {
    title: 'How customers paid',
    columns: [
      column('paid', 'Paid by'),
      naira('fuel', 'Fuel'),
      naira('shop', 'Shop'),
      naira('both', 'Together'),
    ],
    rows: DAY_METHODS.map((method) => ({
      paid: METHOD_TEXT[method],
      fuel: when(pumps, ofFuel[method]),
      shop: when(tills, shop.paid[method]),
      both: when(any, both[method]),
    })),
    totals: {
      paid: 'Total',
      fuel: when(pumps, fuel.salesKobo),
      shop: when(tills, shop.netKobo),
      both: when(any, fuel.salesKobo + shop.netKobo),
    },
    empty: '',
    notes: [
      'Fuel cash is the sales less card and transfer. What the shop gave back is taken off the way it was given back.',
    ],
  };
}

function shopByCategory({ shop }: DayFigures, names: Names): ReportSection {
  return {
    title: 'Shop sales by category',
    columns: [
      column('category', 'Category'),
      naira('sales', 'Sales'),
      naira('returned', 'Given back'),
      naira('net', 'Net'),
    ],
    rows: shop.categories
      .map((line) => ({
        category: names.category(line.categoryId),
        sales: text(line.salesKobo),
        returned: text(line.returnsKobo),
        net: text(line.netKobo),
      }))
      .sort((a, b) => a.category.localeCompare(b.category)),
    totals:
      shop.categories.length > 0
        ? {
            category: 'Total',
            sales: text(shop.salesKobo),
            returned: text(shop.returnsKobo),
            net: text(shop.netKobo),
          }
        : null,
    empty: 'The shop sold nothing on this day.',
  };
}

function shiftsOf(day: StationDayRead, names: Names): ReportSection {
  const { fuel } = day.figures;
  return {
    title: 'Shifts',
    columns: [
      column('attendant', 'Attendant'),
      column('opened', 'Opened'),
      column('status', 'Status'),
      naira('sales', 'Fuel sales'),
      naira('declared', 'Cash counted'),
      naira('difference', 'Difference'),
    ],
    rows: day.shifts.map((shift) => ({
      attendant: names.person(shift.attendantId),
      opened: LAGOS_CLOCK.format(shift.openedAt),
      status: STATUS_TEXT[shift.status]!,
      sales: text(shiftFuel(shift).salesKobo),
      declared: text(shift.count?.declaredCashKobo ?? null),
      difference: text(shift.count?.varianceKobo ?? null),
    })),
    totals:
      day.shifts.length > 0
        ? {
            attendant: 'Total',
            sales: when(fuelRecorded(day.figures), fuel.salesKobo),
            declared: when(
              day.shifts.some(({ count }) => count !== null),
              day.shifts.reduce((sum, { count }) => sum + (count?.declaredCashKobo ?? 0n), 0n),
            ),
            difference: fuel.countedShifts > 0 ? text(fuel.cashDifferenceKobo) : null,
          }
        : null,
    empty: 'No shift was opened on this day.',
    notes: ['A difference below zero is short. It counts the expenses approved since the count.'],
  };
}

function tillsOf({ tills, figures: { shop } }: StationDayRead): ReportSection {
  const marts = tills.filter((till) => !till.insideShift);
  const taken = ({ paid, refunded }: (typeof marts)[number]) =>
    DAY_METHODS.reduce((sum, method) => sum + paid[method] - refunded[method], 0n);
  return {
    title: 'Shop tills',
    columns: [
      column('cashier', 'Cashier'),
      column('opened', 'Opened'),
      column('status', 'Status'),
      naira('sales', 'Net sales'),
      naira('declared', 'Cash counted'),
      naira('difference', 'Difference'),
    ],
    rows: marts.map((till) => ({
      cashier: till.cashierName ?? 'Unknown',
      opened: LAGOS_CLOCK.format(till.openedAt),
      status: STATUS_TEXT[till.status]!,
      sales: text(taken(till)),
      declared: text(till.count ? till.count.declaredCashKobo - till.count.openingFloatKobo : null),
      difference: text(till.count?.varianceKobo ?? null),
    })),
    totals:
      marts.length > 0
        ? {
            cashier: 'Total',
            sales: text(marts.reduce((sum, till) => sum + taken(till), 0n)),
            declared: when(
              shop.countedTills > 0,
              marts.reduce(
                (sum, { count }) =>
                  sum + (count ? count.declaredCashKobo - count.openingFloatKobo : 0n),
                0n,
              ),
            ),
            difference: shop.countedTills > 0 ? text(shop.cashDifferenceKobo) : null,
          }
        : null,
    empty: 'No shop till was opened on this day.',
    notes:
      marts.length === 0
        ? []
        : [
            'Cash counted is without the opening float. What attendants sold from their shifts is in those shifts’ cash.',
          ],
  };
}

function cardTerminals({ shifts, tills, figures: { card } }: StationDayRead): ReportSection {
  const closed = [...shifts, ...tills].some(({ status }) => status !== 'open');
  return {
    title: 'Card terminals',
    columns: [column('line', 'Card sales'), naira('amount', 'Amount')],
    rows: [
      {
        line: 'Checked against a terminal’s total',
        amount: when(card.differenceKobo !== null, card.checkedKobo),
      },
      { line: 'No terminal total entered yet', amount: when(closed, card.uncheckedKobo) },
      { line: 'Difference (terminals less sales)', amount: text(card.differenceKobo) },
    ],
    totals: null,
    empty: '',
    notes: ['Card sales of the shifts that closed and the shop tills that were counted.'],
  };
}

function expensesOf(
  spent: Awaited<ReturnType<typeof expenseFigures>>['byCategory'],
  { expenses }: DayFigures,
  names: Names,
): ReportSection {
  return {
    title: 'Expenses',
    columns: [
      column('category', 'Category'),
      naira('approved', 'Approved'),
      naira('pending', 'Waiting'),
      naira('rejected', 'Rejected'),
    ],
    rows: spent.map((line) => ({
      category: names.expense(line.categoryId!),
      approved: line.approvedKobo,
      pending: line.pendingKobo,
      rejected: line.rejectedKobo,
    })),
    totals:
      spent.length > 0
        ? {
            category: 'Total',
            approved: text(expenses.approved.kobo),
            pending: text(expenses.pending.kobo),
            rejected: text(expenses.rejected.kobo),
          }
        : null,
    empty: 'No expense was recorded for this day.',
  };
}

function lodgement({ lodge }: DayFigures): ReportSection {
  return {
    title: 'Cash to lodge',
    columns: [column('line', 'Cash'), naira('amount', 'Amount')],
    rows: [
      {
        line: 'Cash counted in shifts and tills, without floats',
        amount: when(lodge.counted > 0, lodge.declaredKobo),
      },
      {
        line: 'Cash expenses already paid out of it',
        amount: when(lodge.counted > 0, lodge.cashExpensesPaidKobo),
      },
    ],
    totals: { line: 'Cash to lodge', amount: when(lodge.counted > 0, lodge.toLodgeKobo) },
    empty: '',
    notes: [
      'The cash was counted after these expenses were paid, so they are shown and not taken off again.',
    ],
  };
}
