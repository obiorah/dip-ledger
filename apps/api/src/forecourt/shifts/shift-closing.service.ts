import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  fuelSales,
  fuelSaleVoids,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  meterResets,
  nozzles,
  pumps,
  pumpTests,
  shiftClosings,
  shiftClosingSegments,
  shiftDecisions,
  shiftDeclarations,
  shiftNozzles,
  shiftPriceReadings,
  shifts,
  tenants,
  type TenantTx,
} from '@dip-ledger/db';
import {
  cashVarianceKobo,
  countedCashKobo,
  meterReadingToMl,
  nonCashFromSales,
  priceSegments,
  readingFor,
  shiftTotals,
  standingTests,
  varianceBand,
  type NonCash,
  type NozzleProblem,
  type ShiftTotals,
} from '@dip-ledger/domain';
import { shiftClosingUpload, shiftRecountUpload } from '@dip-ledger/contracts';
import { shiftCashExpenses } from '../../expenses/expense-cash.js';
import { AuditService } from '../../audit/audit.service.js';
import { ShiftAlertsService } from '../../notifications/shift-alerts.service.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../../sync/sync-handlers.js';
import { closesForOthers, lockedShift, newRecord, pricesAt } from './shift-records.js';
import { postTankSales } from './tank-sales.js';
import { closeForecourtTill, forecourtCashKobo } from '../../mart/forecourt-till.js';

type Closing = (typeof shiftClosingUpload)['_output'];
type Recount = (typeof shiftRecountUpload)['_output'];
type Shift = typeof shifts.$inferSelect;

/** Who enters a closing: a member of staff on a device, or an owner in the back office (SHF-17). */
export interface ClosedBy {
  tenantId: string;
  stationId: string;
  userId: string;
  deviceId: string | null;
  deviceAt: Date;
}
type Cash = Pick<Recount, 'declared_cash_kobo'> &
  Partial<Pick<Recount, 'cash_count' | 'expected_cash_kobo'>>;

/**
 * SHF-07, SHF-09 to SHF-12: closing a shift and counting its cash, and counting it again after a rejection.
 * The server works out every figure itself; the device's are a preview. A correction (SHF-17) goes through
 * the same `closeVersion`.
 */
@Injectable()
export class ShiftClosingService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
    private readonly alerts: ShiftAlertsService,
  ) {}

  onModuleInit(): void {
    this.handlers.register('shift_closings', {
      permission: 'shift.close',
      entitlement: 'forecourt.shifts',
      apply: (tx, entry, context) =>
        this.close(tx, entry.id, newRecord(entry, shiftClosingUpload), context),
    });
    this.handlers.register('shift_declarations', {
      permission: 'shift.close',
      entitlement: 'forecourt.shifts',
      apply: (tx, entry, context) =>
        this.recount(tx, entry.id, newRecord(entry, shiftRecountUpload), context),
    });
  }

  private async close(tx: TenantTx, id: string, input: Closing, context: SyncContext) {
    const shift = await lockedShift(tx, input.shift_id, context.stationId);
    // ROLE-02: attendants close their own shifts, managers any at their station.
    if (shift.attendantId !== context.userId && !closesForOthers(context))
      throw new SyncRejection('PERMISSION_DENIED', 'This is another attendant’s shift.');
    if (shift.status !== 'open')
      throw new SyncRejection('SHIFT_CLOSED', 'The shift is already closed.');
    // DEV-04 (CTO, 2 Jan 2027): a phone whose clock was put right during the shift may close it "before" it opened.
    // It closes as it opened then, and recordTimeFlag tells a manager.
    const closedAt = context.deviceAt < shift.openedAt ? shift.openedAt : context.deviceAt;
    const closing = new Map(input.nozzles.map((item) => [item.nozzle_id, item.closing_meter]));
    const after = await this.closeVersion(tx, context, {
      id,
      shift,
      version: 1,
      closedAt,
      closing,
      nonCash: await this.nonCash(tx, shift, input),
      cash: input,
    });
    await this.setMeters(tx, closing, closedAt);
    await this.alerts.openTooLong(tx, shift, closedAt);
    // SHF-11: the nozzles are free for the next shift even while the variance waits.
    await tx
      .update(shiftNozzles)
      .set({ releasedAt: closedAt })
      .where(eq(shiftNozzles.shiftId, shift.id));
    await this.audit.record(tx, auditActorFor(context), {
      action: 'shift.close',
      entityType: 'shift',
      entityId: shift.id,
      stationId: context.stationId,
      before: { status: shift.status },
      after,
      deviceAt: context.deviceAt,
    });
  }

  /**
   * SHF-09, SHF-17: saves one version of a shift's closing with its first count of the cash, and says whether
   * that closes the shift. The caller has locked the shift and writes the audit entry, with what this returns.
   */
  async closeVersion(
    tx: TenantTx,
    by: ClosedBy,
    made: {
      id: string;
      shift: Shift;
      version: number;
      closedAt: Date;
      closing: ReadonlyMap<string, string>;
      /** A corrected shift's opening meters; otherwise those it was opened with. */
      opening?: ReadonlyMap<string, string>;
      nonCash: Pick<NonCash, 'cardKobo' | 'transferKobo'>;
      cash: Cash;
    },
  ) {
    const { id, shift, closing, nonCash } = made;
    const { totals, opening, readings } = await this.totals(tx, made);
    await tx.insert(shiftClosings).values({
      id,
      tenantId: by.tenantId,
      stationId: by.stationId,
      shiftId: shift.id,
      version: made.version,
      closedAt: made.closedAt,
      expectedSalesKobo: totals.expectedSalesKobo,
      latePriceReading: totals.latePriceReading,
      createdBy: by.userId,
      deviceId: by.deviceId,
    });
    await tx.insert(shiftClosingSegments).values(
      totals.nozzles.flatMap((nozzle) =>
        nozzle.segments.map((segment, index) => ({
          tenantId: by.tenantId,
          stationId: by.stationId,
          shiftId: shift.id,
          closingId: id,
          nozzleId: nozzle.nozzleId,
          segment: index,
          startsAt: segment.from,
          openingMeter: opening.get(nozzle.nozzleId)!,
          priceKobo: segment.priceKobo,
          // BR-SHF-05: the meter when the next price began; the last price ends at the closing meter.
          endMeter:
            nozzle.segments[index + 1] === undefined
              ? closing.get(nozzle.nozzleId)!
              : readingFor(
                  readings.filter(({ nozzleId }) => nozzleId === nozzle.nozzleId),
                  nozzle.segments[index + 1]!.from,
                )!.meter,
          returnedMilli: segment.returned,
          soldMilli: segment.sold,
          valueKobo: segment.valueKobo,
          estimated: segment.estimated,
        })),
      ),
    );
    await postTankSales(tx, {
      closingId: id,
      shift,
      version: made.version,
      closedAt: made.closedAt,
    });
    const declared = await this.declare(tx, by, {
      id,
      shift,
      closingId: id,
      attempt: 1,
      expectedSalesKobo: totals.expectedSalesKobo,
      nonCash,
      cash: made.cash,
    });
    return {
      closingId: id,
      version: made.version,
      closedAt: made.closedAt.toISOString(),
      nozzles: totals.nozzles.map((nozzle) => ({
        nozzleId: nozzle.nozzleId,
        openingMeter: opening.get(nozzle.nozzleId),
        closingMeter: closing.get(nozzle.nozzleId),
        returnedMilli: nozzle.returned.toString(),
        soldMilli: nozzle.sold.toString(),
        valueKobo: nozzle.valueKobo.toString(),
      })),
      latePriceReading: totals.latePriceReading,
      ...declared,
    };
  }

  /** BR-SHF-03: the readings the next shift starts from. */
  async setMeters(tx: TenantTx, closing: ReadonlyMap<string, string>, closedAt: Date) {
    if (closing.size === 0) return;
    // SET-05: a closing that arrives after a meter was replaced doesn't bring the old meter's reading back.
    const replaced = await tx
      .select({ nozzleId: meterResets.nozzleId })
      .from(meterResets)
      .where(
        and(
          inArray(meterResets.nozzleId, [...closing.keys()]),
          gt(meterResets.createdAt, closedAt),
        ),
      );
    for (const [nozzleId, meterReading] of closing)
      if (!replaced.some((reset) => reset.nozzleId === nozzleId))
        await tx.update(nozzles).set({ meterReading }).where(eq(nozzles.id, nozzleId));
  }

  /** SHF-12: the manager counts the cash again. The meters and the earlier declarations stay as they were. */
  private async recount(tx: TenantTx, id: string, input: Recount, context: SyncContext) {
    const shift = await lockedShift(tx, input.shift_id, context.stationId);
    // "Sends the shift back to the manager": an attendant can't count again on their own.
    if (!closesForOthers(context))
      throw new SyncRejection('PERMISSION_DENIED', 'A manager counts the cash again.');
    const [last] = await tx
      .select({
        declaration: shiftDeclarations,
        decision: shiftDecisions.decision,
        version: shiftClosings.version,
      })
      .from(shiftDeclarations)
      .innerJoin(shiftClosings, eq(shiftClosings.id, shiftDeclarations.closingId))
      .leftJoin(shiftDecisions, eq(shiftDecisions.declarationId, shiftDeclarations.id))
      .where(eq(shiftDeclarations.shiftId, shift.id))
      .orderBy(desc(shiftClosings.version), desc(shiftDeclarations.attempt))
      .limit(1);
    if (shift.status !== 'pending_approval' || last?.decision !== 'reject')
      throw new SyncRejection('NO_RECOUNT_NEEDED', 'This shift was not sent back for a recount.');
    // SHF-12 (ADR 0007, item 6): a recount counts the money again; a wrong meter is fixed by reopening (SHF-17).
    // ADR 0008 item 3: a recount never corrects a closing meter; a correction entry comes with meter photos (P1.4).
    const entered = await this.nonCash(tx, shift, input);
    const declared = await this.declare(tx, context, {
      id,
      shift,
      closingId: last.declaration.closingId,
      attempt: last.declaration.attempt + 1,
      expectedSalesKobo: last.declaration.expectedSalesKobo,
      // SHF-17: a correction may have changed what was paid by card and transfer, and single sales stay as
      // they were, so after one the corrected totals count.
      nonCash: last.version > 1 && shift.mode !== 'totals' ? last.declaration : entered,
      cash: input,
    });
    await this.audit.record(tx, auditActorFor(context), {
      action: 'shift.recount',
      entityType: 'shift',
      entityId: shift.id,
      stationId: context.stationId,
      before: {
        declarationId: last.declaration.id,
        declaredCashKobo: last.declaration.declaredCashKobo.toString(),
        varianceKobo: last.declaration.varianceKobo.toString(),
      },
      after: { declarationId: id, ...declared },
      deviceAt: context.deviceAt,
    });
  }

  /** BR-SHF-06 to BR-SHF-08: one count of the cash, and whether it closes the shift. */
  private async declare(
    tx: TenantTx,
    by: ClosedBy,
    count: {
      id: string;
      shift: Shift;
      closingId: string;
      attempt: number;
      expectedSalesKobo: bigint;
      nonCash: Pick<NonCash, 'cardKobo' | 'transferKobo'>;
      cash: Cash;
    },
  ) {
    const { cash, nonCash, shift } = count;
    if (
      cash.cash_count &&
      countedCashKobo(cash.cash_count.notes, cash.cash_count.coins_kobo) !== cash.declared_cash_kobo
    )
      throw new SyncRejection('INVALID_RECORD', 'The notes and coins do not add up to the total.');
    const [limits] = await tx
      .select({ tier1Kobo: tenants.varianceTier1Kobo, tier2Kobo: tenants.varianceTier2Kobo })
      .from(tenants);
    // POS-12: the cash of the attendant's forecourt mart sales, on its own line; selling there stops.
    const martCashKobo = await forecourtCashKobo(tx, shift.id);
    await closeForecourtTill(tx, shift.id);
    // EXP1-03: approved expenses paid from the shift's cash (or its forecourt till's) on a line of their own;
    // pending ones don't count until approved, when expense_cash_changes says what changed.
    const pettyCashKobo = (await shiftCashExpenses(tx, shift.id)).approvedKobo;
    const expectedCashKobo =
      count.expectedSalesKobo -
      nonCash.cardKobo -
      nonCash.transferKobo +
      martCashKobo -
      pettyCashKobo;
    const varianceKobo = cashVarianceKobo(cash.declared_cash_kobo, expectedCashKobo);
    const band = varianceBand(varianceKobo, limits!);
    await tx.insert(shiftDeclarations).values({
      id: count.id,
      tenantId: by.tenantId,
      stationId: by.stationId,
      shiftId: shift.id,
      closingId: count.closingId,
      attempt: count.attempt,
      cardKobo: nonCash.cardKobo,
      transferKobo: nonCash.transferKobo,
      expectedSalesKobo: count.expectedSalesKobo,
      expectedCashKobo,
      martCashKobo,
      pettyCashKobo,
      declaredCashKobo: cash.declared_cash_kobo,
      cashCount: cash.cash_count
        ? { notes: cash.cash_count.notes, coinsKobo: cash.cash_count.coins_kobo.toString() }
        : null,
      varianceKobo,
      band,
      declaredAt: by.deviceAt,
      createdBy: by.userId,
      deviceId: by.deviceId,
    });
    const status = band === 'automatic' ? 'closed' : 'pending_approval';
    if (status !== shift.status)
      await tx.update(shifts).set({ status }).where(eq(shifts.id, shift.id));
    await this.alerts.counted(tx, shift, {
      declarationId: count.id,
      band,
      varianceKobo,
      tier1Kobo: limits!.tier1Kobo,
      by: by.userId,
    });
    return {
      status,
      band,
      expectedSalesKobo: count.expectedSalesKobo.toString(),
      cardKobo: nonCash.cardKobo.toString(),
      transferKobo: nonCash.transferKobo.toString(),
      expectedCashKobo: expectedCashKobo.toString(),
      martCashKobo: martCashKobo.toString(),
      pettyCashKobo: pettyCashKobo.toString(),
      declaredCashKobo: cash.declared_cash_kobo.toString(),
      varianceKobo: varianceKobo.toString(),
      // A device that had not yet downloaded something showed another figure before the person agreed.
      ...(cash.expected_cash_kobo === undefined || cash.expected_cash_kobo === expectedCashKobo
        ? {}
        : { shownExpectedCashKobo: cash.expected_cash_kobo.toString() }),
    };
  }

  /** BR-SHF-06, BR-SHF-11: card and transfer from the sales that stand, or as entered in totals mode. */
  private async nonCash(tx: TenantTx, shift: Shift, input: Recount | Closing) {
    const { card_kobo: cardKobo, transfer_kobo: transferKobo } = input;
    if (shift.mode === 'totals') {
      if (cardKobo == null || transferKobo == null)
        throw new SyncRejection('INVALID_RECORD', 'Enter the total card and transfer sales.');
      return { cardKobo, transferKobo };
    }
    if (cardKobo != null || transferKobo != null)
      throw new SyncRejection('INVALID_RECORD', 'This shift records single sales, not totals.');
    return nonCashFromSales(
      await tx
        .select({ method: fuelSales.method, amountKobo: fuelSales.amountKobo })
        .from(fuelSales)
        .leftJoin(fuelSaleVoids, eq(fuelSaleVoids.saleId, fuelSales.id))
        .where(and(eq(fuelSales.shiftId, shift.id), isNull(fuelSaleVoids.id))),
    );
  }

  /** SHF-09, BR-SHF-02, BR-SHF-04, BR-SHF-05: what the meters say was sold. */
  private async totals(
    tx: TenantTx,
    {
      shift,
      closing,
      closedAt,
      nonCash,
      ...made
    }: {
      shift: Shift;
      closing: ReadonlyMap<string, string>;
      opening?: ReadonlyMap<string, string>;
      closedAt: Date;
      nonCash: NonCash;
    },
  ): Promise<{
    totals: ShiftTotals;
    opening: ReadonlyMap<string, string>;
    readings: (typeof shiftPriceReadings.$inferSelect)[];
  }> {
    const held = await tx
      .select({
        nozzleId: shiftNozzles.nozzleId,
        productId: shiftNozzles.productId,
        openingMeter: shiftNozzles.openingMeter,
        name: nozzles.name,
        pump: pumps.name,
      })
      .from(shiftNozzles)
      .innerJoin(nozzles, eq(nozzles.id, shiftNozzles.nozzleId))
      .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
      .where(eq(shiftNozzles.shiftId, shift.id))
      .orderBy(asc(nozzles.id));
    const opening =
      made.opening ?? new Map(held.map((nozzle) => [nozzle.nozzleId, nozzle.openingMeter]));
    if (closing.size !== held.length || held.some(({ nozzleId }) => !closing.has(nozzleId)))
      throw new SyncRejection(
        'CLOSING_METER_MISSING',
        'Enter a closing meter for every nozzle of the shift.',
      );
    const prices = await pricesAt(
      tx,
      held.map(({ productId }) => productId),
      shift.stationId,
    );
    const resets = await tx
      .select()
      .from(meterResets)
      .where(
        and(
          inArray(
            meterResets.nozzleId,
            held.map(({ nozzleId }) => nozzleId),
          ),
          gte(meterResets.createdAt, shift.openedAt),
          lte(meterResets.createdAt, closedAt),
        ),
      );
    const readings = await tx
      .select()
      .from(shiftPriceReadings)
      .where(eq(shiftPriceReadings.shiftId, shift.id))
      .orderBy(asc(shiftPriceReadings.readAt), asc(shiftPriceReadings.id));
    const tests = standingTests(
      await tx.select().from(pumpTests).where(eq(pumpTests.shiftId, shift.id)),
    );
    const label = (id: string) => {
      const nozzle = held.find(({ nozzleId }) => nozzleId === id)!;
      return `${nozzle.pump} ${nozzle.name}`;
    };
    const outcome = shiftTotals(
      held.map((nozzle) => {
        const segments = priceSegments(
          prices,
          nozzle.productId,
          shift.stationId,
          shift.openedAt,
          closedAt,
        );
        if (!segments)
          throw new SyncRejection('NO_PRICE', `${label(nozzle.nozzleId)} had no price.`);
        return {
          nozzleId: nozzle.nozzleId,
          opening: meterReadingToMl(opening.get(nozzle.nozzleId)!)!,
          closing: meterReadingToMl(closing.get(nozzle.nozzleId)!)!,
          segments,
          interimReadings: readings
            .filter(({ nozzleId }) => nozzleId === nozzle.nozzleId)
            .map((reading) => ({ ...reading, meter: meterReadingToMl(reading.meter)! })),
          pumpTests: tests
            .filter(({ nozzleId }) => nozzleId === nozzle.nozzleId)
            .map((test) => ({ at: test.testedAt, returned: test.returnedMilli })),
          meterResets: resets
            .filter(({ nozzleId }) => nozzleId === nozzle.nozzleId)
            .map((reset) => ({
              at: reset.createdAt,
              oldFinal: meterReadingToMl(reset.oldFinal)!,
              newStart: meterReadingToMl(reset.newStart)!,
            })),
        };
      }),
      nonCash,
    );
    if ('problems' in outcome) throw refusal(outcome.problems[0]!, label);
    return { totals: outcome.totals, opening, readings };
  }
}

function refusal(problem: NozzleProblem, label: (nozzleId: string) => string): SyncRejection {
  const nozzle = label(problem.nozzleId);
  switch (problem.code) {
    case 'METER_WENT_DOWN':
      return new SyncRejection(
        problem.code,
        `The closing meter of ${nozzle} is below its opening meter.`,
      );
    case 'INTERIM_READING_MISSING':
      return new SyncRejection(
        problem.code,
        `The price changed during the shift. Enter the meter of ${nozzle} at the change.`,
      );
    case 'TESTS_ABOVE_METER':
      return new SyncRejection(
        problem.code,
        `The pump tests of ${nozzle} are more than its meter counted.`,
      );
  }
}
