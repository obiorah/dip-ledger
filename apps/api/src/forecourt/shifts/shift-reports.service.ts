import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  fuelSales,
  fuelSaleVoids,
  inArray,
  isNotNull,
  isNull,
  ne,
  nozzles,
  products,
  pumps,
  shiftClosings,
  shiftClosingSegments,
  shiftDecisions,
  shiftDeclarations,
  shiftNozzles,
  shiftReopenings,
  shifts,
  stations,
  terminalTotals,
  type TenantDatabase,
} from '@dip-ledger/db';
import {
  dayCards,
  effectiveGrant,
  lineAmountKobo,
  standingTerminalTotals,
  tillCardKobo,
  terminalTotalsSettled,
  type CardCheck,
} from '@dip-ledger/domain';
import type {
  CardCheckItem,
  TerminalChangeItem,
  PriceCorrectedSale,
  ShiftDay,
  ShiftReport,
  ShiftVersion,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { tenantContext } from '../../staff/staff-access.js';
import { forecourtTakings, NO_SHOP_TAKINGS } from '../../mart/forecourt-till.js';
import {
  afterExpensesOf,
  cashExpensesOf,
  sessionExpensesItem,
} from '../../expenses/expense-cash.js';
import { tillTerminalEntries } from '../../mart/till-terminals.js';
import { readTills } from '../../reports/daily-figures.js';
import { changeItems, dayStartOf, isOwner, type KeptTotal } from './terminal-changes.js';
import { closesForOthers, declarationItem, mayCorrect, namesOf } from './shift-records.js';

/** SHF-13, SHF-15, SHF-17: the shifts of one trading day that closed, with their versions and card terminals. */
@Injectable()
export class ShiftReportsService {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  async day(auth: TenantAuth, stationId: string, tradingDay: string): Promise<ShiftDay> {
    const grant = effectiveGrant(auth.assignments, 'reports.station.view', stationId);
    const notFound = new NotFoundException({ code: 'NOT_FOUND', message: 'No such station' });
    // A storekeeper's reports are of stock, not of cash.
    if (!grant || grant.qualifier === 'stock_only') throw notFound;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw notFound;
      const rows = await tx
        .select()
        .from(shifts)
        .where(and(eq(shifts.stationId, stationId), eq(shifts.tradingDay, tradingDay)))
        .orderBy(asc(shifts.openedAt), asc(shifts.id));
      const closed = rows.filter((shift) => shift.status !== 'open');
      const entries = await tx
        .select()
        .from(terminalTotals)
        .where(
          and(eq(terminalTotals.stationId, stationId), eq(terminalTotals.tradingDay, tradingDay)),
        )
        .orderBy(asc(terminalTotals.enteredAt), asc(terminalTotals.id));
      // PRD-GAPS No. 112 (ADR 0038): the shop's tills that were counted, whose terminals the forecourt may share.
      const tills = (
        await readTills(tx, [stationId], { from: tradingDay, to: tradingDay }, false)
      ).filter((till) => !till.insideShift && till.status !== 'open');
      const tillEntries = await tillTerminalEntries(
        tx,
        tills.map(({ tillId }) => tillId),
      );
      const ids = closed.map((shift) => shift.id);
      const closings = await tx
        .select()
        .from(shiftClosings)
        .where(inArray(shiftClosings.shiftId, ids))
        .orderBy(asc(shiftClosings.version));
      const held = await tx
        .select({
          shiftId: shiftNozzles.shiftId,
          nozzleId: shiftNozzles.nozzleId,
          openingMeter: shiftNozzles.openingMeter,
          name: nozzles.name,
          pump: pumps.name,
          productName: products.name,
          unit: products.unit,
        })
        .from(shiftNozzles)
        .innerJoin(nozzles, eq(nozzles.id, shiftNozzles.nozzleId))
        .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
        .innerJoin(products, eq(products.id, shiftNozzles.productId))
        .where(inArray(shiftNozzles.shiftId, ids))
        .orderBy(asc(pumps.name), asc(nozzles.name));
      const segments = await tx
        .select()
        .from(shiftClosingSegments)
        .where(inArray(shiftClosingSegments.shiftId, ids))
        .orderBy(asc(shiftClosingSegments.segment));
      const counts = await tx
        .select({ declaration: shiftDeclarations, decision: shiftDecisions })
        .from(shiftDeclarations)
        .innerJoin(shiftClosings, eq(shiftClosings.id, shiftDeclarations.closingId))
        .leftJoin(shiftDecisions, eq(shiftDecisions.declarationId, shiftDeclarations.id))
        .where(inArray(shiftDeclarations.shiftId, ids))
        .orderBy(asc(shiftClosings.version), asc(shiftDeclarations.attempt));
      const reopenings = await tx
        .select()
        .from(shiftReopenings)
        .where(inArray(shiftReopenings.shiftId, ids));
      // SHF-03 (ADR 0007 item 4): sales made at another price than the one in force then. Voided ones
      // are no sale, so are not listed.
      const corrected = await tx
        .select({
          shiftId: fuelSales.shiftId,
          saleId: fuelSales.id,
          name: nozzles.name,
          pump: pumps.name,
          soldAt: fuelSales.soldAt,
          quantityMilli: fuelSales.quantityMilli,
          unitPriceKobo: fuelSales.unitPriceKobo,
          amountKobo: fuelSales.amountKobo,
          priceInForceKobo: fuelSales.priceInForceKobo,
        })
        .from(fuelSales)
        .innerJoin(nozzles, eq(nozzles.id, fuelSales.nozzleId))
        .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
        .leftJoin(fuelSaleVoids, eq(fuelSaleVoids.saleId, fuelSales.id))
        .where(
          and(
            inArray(fuelSales.shiftId, ids),
            isNotNull(fuelSales.priceInForceKobo),
            ne(fuelSales.unitPriceKobo, fuelSales.priceInForceKobo),
            isNull(fuelSaleVoids.id),
          ),
        )
        .orderBy(asc(fuelSales.soldAt), asc(fuelSales.id));
      const correctedIn = (shiftId: string): PriceCorrectedSale[] =>
        corrected
          .filter((sale) => sale.shiftId === shiftId)
          .map((sale) => ({
            saleId: sale.saleId,
            label: `${sale.pump} ${sale.name}`,
            soldAt: sale.soldAt.toISOString(),
            quantityMilli: sale.quantityMilli.toString(),
            chargedPriceKobo: sale.unitPriceKobo.toString(),
            chargedKobo: sale.amountKobo.toString(),
            priceInForceKobo: sale.priceInForceKobo!.toString(),
            valueKobo: lineAmountKobo(sale.quantityMilli, sale.priceInForceKobo!).toString(),
          }));
      const name = await namesOf(tx, [
        ...reopenings.map((reopening) => reopening.reopenedBy),
        ...entries.map((entry) => entry.createdBy),
        ...[...tillEntries.values()].flat().map((entry) => entry.createdBy),
        ...closed.map((shift) => shift.attendantId),
        ...counts.flatMap(({ declaration, decision }) => [
          declaration.createdBy,
          ...(decision ? [decision.decidedBy] : []),
        ]),
      ]);
      // EXP1-03, EXP1-04: the cash expenses, and the figures after those decided since the count.
      const after = await afterExpensesOf(tx, {
        declarationIds: counts.map(({ declaration }) => declaration.id),
      });
      const spent = await cashExpensesOf(tx, { shiftIds: ids });
      const spentItems = new Map(
        await Promise.all(
          closed.map(
            async (shift) =>
              [shift.id, await sessionExpensesItem(tx, spent.get(shift.id))] as const,
          ),
        ),
      );
      const versionOf = (closing: typeof shiftClosings.$inferSelect): ShiftVersion => {
        const reopening = reopenings.find((each) => each.closingId === closing.id);
        return {
          version: closing.version,
          latePriceReading: closing.latePriceReading,
          nozzles: held
            .filter((nozzle) => nozzle.shiftId === closing.shiftId)
            .map((nozzle) => {
              const parts = segments.filter(
                (part) => part.closingId === closing.id && part.nozzleId === nozzle.nozzleId,
              );
              const total = (key: 'returnedMilli' | 'soldMilli' | 'valueKobo') =>
                parts.reduce((sum, part) => sum + part[key], 0n).toString();
              return {
                nozzleId: nozzle.nozzleId,
                label: `${nozzle.pump} ${nozzle.name}`,
                productName: nozzle.productName,
                unit: nozzle.unit,
                openingMeter: parts[0]!.openingMeter ?? nozzle.openingMeter,
                closingMeter: parts.at(-1)!.endMeter,
                testedMilli: total('returnedMilli'),
                soldMilli: total('soldMilli'),
                valueKobo: total('valueKobo'),
                prices: parts.map((part) => ({
                  priceKobo: part.priceKobo.toString(),
                  soldMilli: part.soldMilli.toString(),
                  valueKobo: part.valueKobo.toString(),
                  estimated: part.estimated,
                })),
              };
            }),
          declarations: counts
            .filter(({ declaration }) => declaration.closingId === closing.id)
            .map((row) => declarationItem(row, name, after)),
          reopened: reopening
            ? {
                reason: reopening.reason,
                at: reopening.reopenedAt.toISOString(),
                byName: name(reopening.reopenedBy),
              }
            : null,
        };
      };
      // POS-12: shop card sales go through the same terminals as the fuel's.
      const shop = await forecourtTakings(tx, ids);
      const dayStart = await dayStartOf(tx);
      const settled = terminalTotalsSettled(tradingDay, dayStart, new Date());
      const mayEnter = closesForOthers({ assignments: auth.assignments, stationId });
      const standing = (of: readonly KeptTotal[]): ShownTotal[] =>
        standingTerminalTotals(of).map((total) => ({
          ...total,
          changes: changeItems(of, total.label, { tradingDay, dayStart, name }),
        }));
      const terminalsOf = (shiftId: string | null) =>
        standing(entries.filter((entry) => entry.shiftId === shiftId));
      const units = closed.map((shift) => ({
        cardKobo:
          counts.filter(({ declaration }) => declaration.shiftId === shift.id).at(-1)!.declaration
            .cardKobo + (shop.get(shift.id) ?? NO_SHOP_TAKINGS).cardKobo,
        terminals: terminalsOf(shift.id),
      }));
      const cards = dayCards(
        terminalsOf(null),
        units,
        tills.map((till) => ({
          cardKobo: tillCardKobo(till),
          terminals: standing(tillEntries.get(till.tillId) ?? []),
        })),
      );
      const reports = closed.map((shift, index): ShiftReport => {
        const versions = closings.filter((each) => each.shiftId === shift.id);
        const closing = versions.at(-1)!;
        const takings = shop.get(shift.id) ?? NO_SHOP_TAKINGS;
        return {
          shiftId: shift.id,
          attendantName: name(shift.attendantId),
          attendantRole: shift.attendantRole,
          mode: shift.mode as ShiftReport['mode'],
          status: shift.status as ShiftReport['status'],
          openedAt: shift.openedAt.toISOString(),
          closedAt: closing.closedAt.toISOString(),
          ...versionOf(closing),
          earlier: versions.slice(0, -1).map(versionOf),
          card: cardCheckOf(units[index]!.terminals, cards.shifts[index]!),
          priceCorrected: correctedIn(shift.id),
          shop: {
            cashKobo: takings.cashKobo.toString(),
            cardKobo: takings.cardKobo.toString(),
            transferKobo: takings.transferKobo.toString(),
          },
          expenses: spentItems.get(shift.id)!,
        };
      });
      // NFR-22: only the forecourt's totals have a slip photo, so a shop till's total names none.
      const photographed = new Set(entries.map(({ id }) => id));
      const dayCard = cardCheckOf(cards.day.terminals, cards.day);
      return {
        openShifts: rows.length - closed.length,
        card: {
          ...dayCard,
          terminals: dayCard.terminals.map(({ id, ...terminal }) =>
            id && photographed.has(id) ? { id, ...terminal } : terminal,
          ),
        },
        withShop: cards.tills.some(({ basis }) => basis === 'day'),
        mayEnter,
        mayReplace: mayEnter && (!settled || isOwner(auth.assignments)),
        mayReopen: effectiveGrant(auth.assignments, 'shift.reopen', stationId) !== null,
        mayCorrect: mayCorrect(auth.assignments, stationId),
        shifts: reports,
      };
    });
  }
}

/** A standing total with what it replaced. */
export type ShownTotal = KeptTotal & { changes: TerminalChangeItem[] };

export const cardCheckOf = (terminals: readonly ShownTotal[], check: CardCheck): CardCheckItem => ({
  // NFR-22: the id names the standing total's slip photo (GET /documents).
  terminals: terminals.map(({ id, label, totalKobo, changes }) => ({
    id,
    label,
    totalKobo: totalKobo.toString(),
    changes,
  })),
  cardSalesKobo: check.cardSalesKobo.toString(),
  differenceKobo: check.differenceKobo?.toString() ?? null,
  alert: check.alert,
  basis: check.basis,
});
