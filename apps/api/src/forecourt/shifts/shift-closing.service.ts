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
import { AuditService } from '../../audit/audit.service.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../../sync/sync-handlers.js';
import { closesForOthers, lockedShift, newRecord, pricesAt } from './shift-records.js';

type Closing = (typeof shiftClosingUpload)['_output'];
type Recount = (typeof shiftRecountUpload)['_output'];
type Shift = typeof shifts.$inferSelect;

/**
 * SHF-07, SHF-09 to SHF-12: closing a shift and counting its cash, and counting it again after a rejection.
 * The server works out every figure itself; the device's are a preview.
 */
@Injectable()
export class ShiftClosingService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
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
    if (context.deviceAt < shift.openedAt)
      throw new SyncRejection('INVALID_RECORD', 'The shift closes before it opened.');
    const nonCash = await this.nonCash(tx, shift, input);
    const { totals, closing, readings } = await this.totals(tx, shift, input, nonCash, context);

    await tx.insert(shiftClosings).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      shiftId: shift.id,
      version: 1,
      closedAt: context.deviceAt,
      expectedSalesKobo: totals.expectedSalesKobo,
      latePriceReading: totals.latePriceReading,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    await tx.insert(shiftClosingSegments).values(
      totals.nozzles.flatMap((nozzle) =>
        nozzle.segments.map((segment, index) => ({
          tenantId: context.tenantId,
          stationId: context.stationId,
          shiftId: shift.id,
          closingId: id,
          nozzleId: nozzle.nozzleId,
          segment: index,
          startsAt: segment.from,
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
    // SET-05: a closing that arrives after a meter was replaced doesn't bring the old meter's reading back.
    const replaced = await tx
      .select({ nozzleId: meterResets.nozzleId })
      .from(meterResets)
      .where(
        and(
          inArray(meterResets.nozzleId, [...closing.keys()]),
          gt(meterResets.createdAt, context.deviceAt),
        ),
      );
    for (const [nozzleId, meterReading] of closing)
      if (!replaced.some((reset) => reset.nozzleId === nozzleId))
        await tx.update(nozzles).set({ meterReading }).where(eq(nozzles.id, nozzleId));
    // SHF-11: the nozzles are free for the next shift even while the variance waits.
    await tx
      .update(shiftNozzles)
      .set({ releasedAt: context.deviceAt })
      .where(eq(shiftNozzles.shiftId, shift.id));
    const declared = await this.declare(tx, context, {
      id,
      shift,
      closingId: id,
      attempt: 1,
      expectedSalesKobo: totals.expectedSalesKobo,
      nonCash,
      input,
    });
    await this.audit.record(tx, auditActorFor(context), {
      action: 'shift.close',
      entityType: 'shift',
      entityId: shift.id,
      stationId: context.stationId,
      before: { status: shift.status },
      after: {
        closingId: id,
        closedAt: context.deviceAt.toISOString(),
        nozzles: totals.nozzles.map((nozzle) => ({
          nozzleId: nozzle.nozzleId,
          closingMeter: closing.get(nozzle.nozzleId),
          returnedMilli: nozzle.returned.toString(),
          soldMilli: nozzle.sold.toString(),
          valueKobo: nozzle.valueKobo.toString(),
        })),
        latePriceReading: totals.latePriceReading,
        ...declared,
      },
      deviceAt: context.deviceAt,
    });
  }

  /** SHF-12: the manager counts the cash again. The meters and the earlier declarations stay as they were. */
  private async recount(tx: TenantTx, id: string, input: Recount, context: SyncContext) {
    const shift = await lockedShift(tx, input.shift_id, context.stationId);
    // "Sends the shift back to the manager": an attendant can't count again on their own.
    if (!closesForOthers(context))
      throw new SyncRejection('PERMISSION_DENIED', 'A manager counts the cash again.');
    const [last] = await tx
      .select({ declaration: shiftDeclarations, decision: shiftDecisions.decision })
      .from(shiftDeclarations)
      .innerJoin(shiftClosings, eq(shiftClosings.id, shiftDeclarations.closingId))
      .leftJoin(shiftDecisions, eq(shiftDecisions.declarationId, shiftDeclarations.id))
      .where(eq(shiftDeclarations.shiftId, shift.id))
      .orderBy(desc(shiftClosings.version), desc(shiftDeclarations.attempt))
      .limit(1);
    if (shift.status !== 'pending_approval' || last?.decision !== 'reject')
      throw new SyncRejection('NO_RECOUNT_NEEDED', 'This shift was not sent back for a recount.');
    // TODO(PRD-GAP): SHF-12 says "recount". May the manager also correct a closing meter then? For now only
    // the money is counted again, and a wrong meter needs the owner's reopening (SHF-17).
    const declared = await this.declare(tx, context, {
      id,
      shift,
      closingId: last.declaration.closingId,
      attempt: last.declaration.attempt + 1,
      expectedSalesKobo: last.declaration.expectedSalesKobo,
      nonCash: await this.nonCash(tx, shift, input),
      input,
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
    context: SyncContext,
    count: {
      id: string;
      shift: Shift;
      closingId: string;
      attempt: number;
      expectedSalesKobo: bigint;
      nonCash: Pick<NonCash, 'cardKobo' | 'transferKobo'>;
      input: Recount | Closing;
    },
  ) {
    const { input, nonCash, shift } = count;
    if (
      input.cash_count &&
      countedCashKobo(input.cash_count.notes, input.cash_count.coins_kobo) !==
        input.declared_cash_kobo
    )
      throw new SyncRejection('INVALID_RECORD', 'The notes and coins do not add up to the total.');
    const [limits] = await tx
      .select({ tier1Kobo: tenants.varianceTier1Kobo, tier2Kobo: tenants.varianceTier2Kobo })
      .from(tenants);
    const expectedCashKobo = count.expectedSalesKobo - nonCash.cardKobo - nonCash.transferKobo;
    const varianceKobo = cashVarianceKobo(input.declared_cash_kobo, expectedCashKobo);
    const band = varianceBand(varianceKobo, limits!);
    await tx.insert(shiftDeclarations).values({
      id: count.id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      shiftId: shift.id,
      closingId: count.closingId,
      attempt: count.attempt,
      cardKobo: nonCash.cardKobo,
      transferKobo: nonCash.transferKobo,
      expectedSalesKobo: count.expectedSalesKobo,
      expectedCashKobo,
      declaredCashKobo: input.declared_cash_kobo,
      cashCount: input.cash_count
        ? { notes: input.cash_count.notes, coinsKobo: input.cash_count.coins_kobo.toString() }
        : null,
      varianceKobo,
      band,
      declaredAt: context.deviceAt,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    const status = band === 'automatic' ? 'closed' : 'pending_approval';
    if (status !== shift.status)
      await tx.update(shifts).set({ status }).where(eq(shifts.id, shift.id));
    return {
      status,
      band,
      expectedSalesKobo: count.expectedSalesKobo.toString(),
      cardKobo: nonCash.cardKobo.toString(),
      transferKobo: nonCash.transferKobo.toString(),
      expectedCashKobo: expectedCashKobo.toString(),
      declaredCashKobo: input.declared_cash_kobo.toString(),
      varianceKobo: varianceKobo.toString(),
      // A device that had not yet downloaded something showed another figure before the person agreed.
      ...(input.expected_cash_kobo === expectedCashKobo
        ? {}
        : { shownExpectedCashKobo: input.expected_cash_kobo.toString() }),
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
    shift: Shift,
    input: Closing,
    nonCash: NonCash,
    context: SyncContext,
  ): Promise<{
    totals: ShiftTotals;
    closing: Map<string, string>;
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
    const closing = new Map(input.nozzles.map((item) => [item.nozzle_id, item.closing_meter]));
    if (closing.size !== held.length || held.some(({ nozzleId }) => !closing.has(nozzleId)))
      throw new SyncRejection(
        'CLOSING_METER_MISSING',
        'Enter a closing meter for every nozzle of the shift.',
      );
    const prices = await pricesAt(
      tx,
      held.map(({ productId }) => productId),
      context.stationId,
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
          lte(meterResets.createdAt, context.deviceAt),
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
          context.stationId,
          shift.openedAt,
          context.deviceAt,
        );
        if (!segments)
          throw new SyncRejection('NO_PRICE', `${label(nozzle.nozzleId)} had no price.`);
        return {
          nozzleId: nozzle.nozzleId,
          opening: meterReadingToMl(nozzle.openingMeter)!,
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
    return { totals: outcome.totals, closing, readings };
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
