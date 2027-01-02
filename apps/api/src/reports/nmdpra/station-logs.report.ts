import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  nozzles,
  prices,
  products,
  productUnits,
  pumpTests,
  pumps,
  shifts,
  tanks,
  tenants,
  tradingDays,
  type TenantDatabase,
} from '@dip-ledger/db';
import { chargedChanges, tradingDayBounds } from '@dip-ledger/domain';
import type { ReportRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { namesOf } from '../../forecourt/shifts/shift-records.js';
import { tenantContext } from '../../staff/staff-access.js';
import { reportAsAtText } from '../report-pdf.js';
import { ReportRegistry, type ReportBody, type ReportContext } from '../report-registry.js';
import { RECORDS_GROUP } from './stock-records.report.js';

const SOMEONE = 'Someone who left';
const stationColumn = ({ stations }: ReportContext) =>
  stations.length > 1 ? [{ key: 'station', label: 'Station', type: 'text' as const }] : [];

/** RPT-11 (P1.7): what an inspector asks to see: the pump tests, and every price a station charged. */
@Injectable()
export class StationLogReports implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'pump-tests',
      title: 'Pump test and calibration log',
      description:
        'Every pump test: what was pumped, what went back into the tank, and who saw it.',
      group: RECORDS_GROUP,
      kind: 'stock',
      features: ['forecourt.shifts'],
      build: (context) => this.pumpTests(context),
    });
    this.registry.register({
      key: 'price-log',
      title: 'Fuel price log',
      description: 'Every change of the price at the pump, when it took effect, and who set it.',
      group: RECORDS_GROUP,
      kind: 'cash',
      features: ['forecourt.shifts'],
      build: (context) => this.priceLog(context),
    });
  }

  async pumpTests(context: ReportContext): Promise<ReportBody> {
    const name = new Map(context.stations.map((station) => [station.id, station.name]));
    const { rows, nameOf } = await this.db.withTenant(tenantContext(context.auth), async (tx) => {
      const rows = await tx
        .select({
          test: pumpTests,
          day: shifts.tradingDay,
          pump: pumps.name,
          nozzle: nozzles.name,
          product: products.name,
          unit: products.unit,
        })
        .from(pumpTests)
        .innerJoin(shifts, eq(shifts.id, pumpTests.shiftId))
        .innerJoin(nozzles, eq(nozzles.id, pumpTests.nozzleId))
        .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
        .innerJoin(tanks, eq(tanks.id, nozzles.tankId))
        .innerJoin(products, eq(products.id, tanks.productId))
        .where(
          and(
            inArray(pumpTests.stationId, [...name.keys()]),
            gte(shifts.tradingDay, context.from),
            lte(shifts.tradingDay, context.to),
          ),
        )
        .orderBy(asc(pumpTests.testedAt), asc(pumpTests.id));
      return {
        rows,
        nameOf: await namesOf(
          tx,
          rows.map(({ test }) => test.createdBy),
        ),
      };
    });
    const takenBack = new Map(
      rows.flatMap(({ test }) => (test.reversesId ? [[test.reversesId, test.reason]] : [])),
    );
    const tests = rows.filter(({ test }) => test.reversesId === null);
    return {
      columns: [
        ...stationColumn(context),
        { key: 'day', label: 'Day', type: 'day' },
        { key: 'at', label: 'Tested at', type: 'text' },
        { key: 'pump', label: 'Pump and nozzle', type: 'text' },
        { key: 'product', label: 'Product', type: 'text' },
        { key: 'dispensed', label: 'Pumped', type: 'quantity' },
        { key: 'returned', label: 'Put back', type: 'quantity' },
        { key: 'witness', label: 'Seen by', type: 'text' },
        { key: 'by', label: 'Recorded by', type: 'text' },
        // TODO(PRD-GAP): where is a pump's calibration date recorded before CMP-03 (P3)? Empty until then.
        { key: 'calibrated', label: 'Last calibrated', type: 'day' },
        { key: 'state', label: 'State', type: 'text' },
      ],
      rows: tests.map(({ test, day, pump, nozzle, product }): ReportRow => ({
        station: name.get(test.stationId)!,
        day,
        at: reportAsAtText(test.testedAt.toISOString()),
        pump: `${pump}, ${nozzle}`,
        product,
        dispensed: test.dispensedMilli.toString(),
        returned: test.returnedMilli.toString(),
        witness: test.witness,
        by: nameOf(test.createdBy) ?? SOMEONE,
        calibrated: null,
        state: takenBack.has(test.id)
          ? `Taken back: ${takenBack.get(test.id) ?? 'no reason'}`
          : 'Stands',
      })),
      totals: null,
      notes: [
        ...(tests.every(({ unit }) => unit === 'litre')
          ? ['Every quantity is in litres.']
          : ['Every quantity is in the unit of its product.']),
        'A test that was taken back stays in the log and is in no sales or stock figure.',
        'Dip Ledger does not keep calibration dates yet, so "Last calibrated" is empty. Show the certificate beside this log.',
      ],
    };
  }

  /** TODO(PRD-GAP): does the price display log hold shop items too? Meanwhile fuel, whose price is displayed. */
  async priceLog(context: ReportContext): Promise<ReportBody> {
    const { rows, dayStart, nameOf } = await this.db.withTenant(
      tenantContext(context.auth),
      async (tx) => {
        const [tenant] = await tx.select({ dayStart: tradingDays }).from(tenants);
        const rows = await tx
          .select({ price: prices, product: products.name, pack: productUnits.name })
          .from(prices)
          .innerJoin(products, eq(products.id, prices.productId))
          .leftJoin(productUnits, eq(productUnits.id, prices.unitId))
          .where(and(eq(products.kind, 'fuel'), isNull(prices.cancelledAt)));
        return {
          rows,
          dayStart: tenant!.dayStart,
          nameOf: await namesOf(
            tx,
            rows.flatMap(({ price }) => [price.setBy, ...(price.endedBy ? [price.endedBy] : [])]),
          ),
        };
      },
    );
    const from = tradingDayBounds(context.from, dayStart).from;
    const end = tradingDayBounds(context.to, dayStart).to;
    // A price set for later has not been charged yet.
    const until = end < context.now ? end : new Date(context.now.getTime() + 1);
    const all = rows.map(({ price }) => price);
    const items = new Map(
      rows.map(({ price, product, pack }) => [
        `${price.productId} ${price.unitId ?? ''}`,
        {
          productId: price.productId,
          unitId: price.unitId,
          label: pack ? `${product}, ${pack}` : product,
        },
      ]),
    );
    const changes = context.stations
      .flatMap((station) =>
        [...items.values()].flatMap((item) =>
          chargedChanges(all, { ...item, stationId: station.id }, from, until).map((change) => ({
            ...change,
            station: station.name,
            label: item.label,
          })),
        ),
      )
      .sort(
        (a, b) =>
          a.at.getTime() - b.at.getTime() ||
          a.station.localeCompare(b.station) ||
          a.label.localeCompare(b.label),
      );
    return {
      columns: [
        { key: 'at', label: 'Took effect', type: 'text' },
        ...stationColumn(context),
        { key: 'product', label: 'Product', type: 'text' },
        { key: 'before', label: 'Price before (₦)', type: 'naira' },
        { key: 'after', label: 'New price (₦)', type: 'naira' },
        { key: 'change', label: 'Change (₦)', type: 'naira' },
        { key: 'scope', label: 'What changed', type: 'text' },
        { key: 'by', label: 'Set by', type: 'text' },
        { key: 'setAt', label: 'Set on', type: 'text' },
      ],
      rows: changes.map(({ at, station, label, before, after, ended }): ReportRow => {
        // The person who ended the station's price made this change, not who set the company's long before.
        const who = ended ? before!.endedBy : after?.setBy;
        return {
          at: reportAsAtText(at.toISOString()),
          station,
          product: label,
          before: before?.priceKobo.toString() ?? null,
          after: after?.priceKobo.toString() ?? null,
          change: before && after ? (after.priceKobo - before.priceKobo).toString() : null,
          scope: ended
            ? 'Station price ended'
            : after?.stationId
              ? 'Station price'
              : 'Company price',
          by: (who && nameOf(who)) ?? SOMEONE,
          setAt: ended || !after ? '' : reportAsAtText(after.setAt.toISOString()),
        };
      }),
      totals: null,
      notes: [
        'What each station charged per unit. A company price changes nothing where the station has its own price.',
        'A product’s first price has no price before it. Prices cancelled before they started are left out.',
      ],
    };
  }
}
