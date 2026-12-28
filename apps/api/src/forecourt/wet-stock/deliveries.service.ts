import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import {
  and,
  asc,
  deliveries,
  deliveryClaimEvents,
  deliveryClaims,
  deliveryCosts,
  deliveryMeterReadings,
  deliveryTanks,
  desc,
  dips,
  eq,
  gte,
  inArray,
  lte,
  ne,
  nozzles,
  or,
  products,
  stations,
  tankLedger,
  tanks,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  averageCosts,
  deliveredUnitCostMillikobo,
  deliveryCheck,
  effectiveGrant,
  formatVolume,
  landedCostKobo,
  soldDuringMilli,
  type CostEvent,
} from '@dip-ledger/domain';
import {
  deliveryUpload,
  type ClaimStatus,
  type DeliveryItem,
  type DeliveryList,
  type deliveryClaimDecisionInput,
  type deliveryCostInput,
} from '@dip-ledger/contracts';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { actorOf, tenantContext } from '../../staff/staff-access.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../../sync/sync-handlers.js';
import { namesOf, newRecord, tradingDayAt } from '../shifts/shift-records.js';
import { asCounted } from './tank-ledger-moves.js';

type Upload = (typeof deliveryUpload)['_output'];
type CostInput = (typeof deliveryCostInput)['_output'];
type ClaimDecision = (typeof deliveryClaimDecisionInput)['_output'];

const unitOf = (unit: string) => (unit === 'litre' ? 'L' : unit);

/**
 * WET-03 to WET-06, BR-WET-04: a truck's delivery, recorded on the device offline. Its dips before and after
 * are rows of `dips` that went up first; the server takes their litres from its own chart, adds what the
 * tank's nozzles sold meanwhile, and refuses a tank that had no room for it (WET-05). A short delivery above
 * the tolerance needs a claim note and opens a claim (WET-04). Each tank's received litres go into the tank
 * ledger in the same transaction.
 *
 * WET-06, WET-11, BR-WET-06: costs come with the delivery or later on the web as new entries; litres never
 * change. The weighted average cost per station and product is worked out again from the ledger each time.
 */
@Injectable()
export class DeliveriesService implements OnModuleInit {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.handlers.register('deliveries', {
      permission: 'delivery.receive',
      entitlement: 'forecourt.shifts',
      apply: async (tx, entry, context) => {
        await this.receive(tx, entry.id, newRecord(entry, deliveryUpload), context);
      },
    });
  }

  private async receive(tx: TenantTx, id: string, delivery: Upload, context: SyncContext) {
    const [product] = await tx
      .select({ name: products.name, unit: products.unit })
      .from(products)
      .where(eq(products.id, delivery.product_id));
    if (!product) throw new SyncRejection('NOT_FOUND', 'There is no such product.');
    const unit = unitOf(product.unit);

    const tankIds = delivery.tanks.map((tank) => tank.tank_id);
    const tankRows = await tx
      .select({
        id: tanks.id,
        name: tanks.name,
        productId: tanks.productId,
        capacityMilli: tanks.capacityMilli,
        archivedAt: tanks.archivedAt,
      })
      .from(tanks)
      .where(and(inArray(tanks.id, tankIds), eq(tanks.stationId, context.stationId)));
    const tankOf = new Map(tankRows.map((tank) => [tank.id, tank]));

    const dipIds = delivery.tanks.flatMap((tank) => [tank.before_dip_id, tank.after_dip_id]);
    if (new Set(dipIds).size !== dipIds.length)
      throw new SyncRejection('INVALID_RECORD', 'A dip is used twice in this delivery.');
    const dipRows = await tx
      .select({
        id: dips.id,
        tankId: dips.tankId,
        purpose: dips.purpose,
        volumeMilli: dips.volumeMilli,
        dippedAt: dips.dippedAt,
      })
      .from(dips)
      .where(and(inArray(dips.id, dipIds), eq(dips.stationId, context.stationId)));
    const dipOf = new Map(dipRows.map((dip) => [dip.id, dip]));
    const [used] = await tx
      .select({ id: deliveryTanks.id })
      .from(deliveryTanks)
      .where(
        or(inArray(deliveryTanks.beforeDipId, dipIds), inArray(deliveryTanks.afterDipId, dipIds)),
      )
      .limit(1);
    if (used)
      throw new SyncRejection('INVALID_RECORD', 'A dip of this delivery belongs to another one.');

    const nozzleRows = await tx
      .select({ id: nozzles.id, tankId: nozzles.tankId, archivedAt: nozzles.archivedAt })
      .from(nozzles)
      .where(and(inArray(nozzles.tankId, tankIds), eq(nozzles.stationId, context.stationId)));

    const checked = delivery.tanks.map((entry) => {
      const tank = tankOf.get(entry.tank_id);
      if (!tank) throw new SyncRejection('NOT_FOUND', 'There is no such tank at this station.');
      if (tank.archivedAt && tank.archivedAt <= delivery.discharge_started_at)
        throw new SyncRejection(
          'INVALID_RECORD',
          `${tank.name} was archived before this delivery.`,
        );
      if (tank.productId !== delivery.product_id)
        throw new SyncRejection('INVALID_RECORD', `${tank.name} doesn't hold ${product.name}.`);
      const before = dipOf.get(entry.before_dip_id);
      const after = dipOf.get(entry.after_dip_id);
      if (!before || !after)
        throw new SyncRejection('NOT_FOUND', `A dip of ${tank.name} for this delivery is missing.`);
      if (before.tankId !== tank.id || after.tankId !== tank.id)
        throw new SyncRejection('INVALID_RECORD', `A dip of this delivery is not of ${tank.name}.`);
      if (before.purpose !== 'delivery_before' || after.purpose !== 'delivery_after')
        throw new SyncRejection(
          'INVALID_RECORD',
          `${tank.name}'s dips must be taken before and after the discharge.`,
        );
      if (after.dippedAt < before.dippedAt)
        throw new SyncRejection(
          'INVALID_RECORD',
          `${tank.name}'s dip after the discharge was taken before the one before it.`,
        );
      // TODO(PRD-GAP) default: every nozzle of the tank is read, or "Nothing was sold".
      const own = nozzleRows.filter((nozzle) => nozzle.tankId === tank.id);
      const listed = new Set(entry.meters.map((reading) => reading.nozzle_id));
      for (const nozzleId of listed)
        if (!own.some((nozzle) => nozzle.id === nozzleId))
          throw new SyncRejection('INVALID_RECORD', `A nozzle read is not one of ${tank.name}'s.`);
      if (
        !entry.nothing_sold &&
        own.some(
          (nozzle) =>
            !listed.has(nozzle.id) &&
            (!nozzle.archivedAt || nozzle.archivedAt > delivery.discharge_started_at),
        )
      )
        throw new SyncRejection(
          'INVALID_RECORD',
          `Read every nozzle of ${tank.name}, or say nothing was sold.`,
        );
      const sold = soldDuringMilli(
        entry.meters.map((reading) => ({
          before: reading.before_meter,
          after: reading.after_meter,
        })),
      );
      if (sold === null)
        throw new SyncRejection(
          'INVALID_RECORD',
          `A meter of ${tank.name} reads less after the discharge than before.`,
        );
      return { entry, tank, before, after, sold };
    });

    const check = deliveryCheck({
      waybillMilli: delivery.waybill_milli,
      tanks: checked.map(({ tank, before, after, sold }) => ({
        capacityMilli: tank.capacityMilli,
        beforeMilli: before.volumeMilli,
        afterMilli: after.volumeMilli,
        soldDuringMilli: sold,
      })),
    });
    check.tanks.forEach((result, index) => {
      // WET-05: refused, with the room the tank had.
      if (result.overUllage)
        throw new SyncRejection(
          'INVALID_RECORD',
          `${checked[index]!.tank.name} had room for ${formatVolume(result.ullageMilli)} ${unit}; ` +
            `${formatVolume(result.receivedMilli)} ${unit} is more than that.`,
        );
    });
    if (check.receivedMilli <= 0n)
      throw new SyncRejection('INVALID_RECORD', 'The dips show nothing was received.');
    if (check.claimNeeded && !delivery.claim_note)
      throw new SyncRejection(
        'INVALID_RECORD',
        `${formatVolume(check.shortMilli)} ${unit} short is above the tolerance: type a claim note.`,
      );

    const tradingDay = await tradingDayAt(tx, delivery.discharge_ended_at);
    await tx.insert(deliveries).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      productId: delivery.product_id,
      depot: delivery.depot,
      supplier: delivery.supplier,
      waybillNo: delivery.waybill_no,
      truckNo: delivery.truck_no,
      driverName: delivery.driver_name,
      sealNumbers: delivery.seal_numbers,
      waybillMilli: delivery.waybill_milli,
      receivedMilli: check.receivedMilli,
      shortMilli: check.shortMilli,
      claimNote: check.claimNeeded ? delivery.claim_note : null,
      dischargeStartedAt: delivery.discharge_started_at,
      dischargeEndedAt: delivery.discharge_ended_at,
      tradingDay,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    await tx.insert(deliveryTanks).values(
      checked.map(({ entry, tank, sold }, index) => ({
        id: randomUUID(),
        tenantId: context.tenantId,
        stationId: context.stationId,
        deliveryId: id,
        tankId: tank.id,
        beforeDipId: entry.before_dip_id,
        afterDipId: entry.after_dip_id,
        nothingSold: entry.nothing_sold,
        soldDuringMilli: sold,
        receivedMilli: check.tanks[index]!.receivedMilli,
      })),
    );
    const readings = checked.flatMap(({ entry, tank }) =>
      entry.meters.map((reading) => ({
        id: randomUUID(),
        tenantId: context.tenantId,
        stationId: context.stationId,
        deliveryId: id,
        tankId: tank.id,
        nozzleId: reading.nozzle_id,
        beforeMeter: reading.before_meter,
        afterMeter: reading.after_meter,
      })),
    );
    if (readings.length > 0) await tx.insert(deliveryMeterReadings).values(readings);
    if (delivery.product_cost_per_unit_kobo !== null)
      await tx.insert(deliveryCosts).values({
        id: randomUUID(),
        tenantId: context.tenantId,
        stationId: context.stationId,
        deliveryId: id,
        productCostPerUnitKobo: delivery.product_cost_per_unit_kobo,
        freightKobo: delivery.freight_kobo ?? 0n,
        otherCostsKobo: delivery.other_costs_kobo ?? 0n,
        enteredBy: context.userId,
        enteredAt: context.deviceAt,
        deviceId: context.deviceId,
      });
    const claimId = check.claimNeeded ? randomUUID() : null;
    if (claimId)
      await tx.insert(deliveryClaims).values({
        id: claimId,
        tenantId: context.tenantId,
        stationId: context.stationId,
        deliveryId: id,
        shortMilli: check.shortMilli,
        note: delivery.claim_note!,
        openedAt: context.deviceAt,
        createdBy: context.userId,
      });
    await tx.insert(tankLedger).values(
      checked.map(({ tank }, index) => ({
        tenantId: context.tenantId,
        stationId: context.stationId,
        tankId: tank.id,
        productId: delivery.product_id,
        entryType: 'delivery',
        quantityMilli: check.tanks[index]!.receivedMilli,
        tradingDay,
        occurredAt: delivery.discharge_ended_at,
        sourceType: 'delivery',
        sourceId: id,
      })),
    );
    await this.audit.record(tx, auditActorFor(context), {
      action: 'delivery.receive',
      entityType: 'delivery',
      entityId: id,
      stationId: context.stationId,
      before: null,
      after: {
        productId: delivery.product_id,
        waybillNo: delivery.waybill_no,
        waybillMilli: delivery.waybill_milli.toString(),
        receivedMilli: check.receivedMilli.toString(),
        shortMilli: check.shortMilli.toString(),
        tanks: checked.map(({ tank }, index) => ({
          tankId: tank.id,
          receivedMilli: check.tanks[index]!.receivedMilli.toString(),
        })),
        costEntered: delivery.product_cost_per_unit_kobo !== null,
        claimId,
        tradingDay,
      },
      deviceAt: context.deviceAt,
    });
  }

  /** WET-06: costs entered or corrected on the web; a new entry, audited. The litres never change. */
  async enterCost(auth: TenantAuth, deliveryId: string, input: CostInput): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const delivery = await this.deliveryFor(tx, auth, deliveryId);
      const [previous] = await tx
        .select({
          productCostPerUnitKobo: deliveryCosts.productCostPerUnitKobo,
          freightKobo: deliveryCosts.freightKobo,
          otherCostsKobo: deliveryCosts.otherCostsKobo,
        })
        .from(deliveryCosts)
        .where(eq(deliveryCosts.deliveryId, deliveryId))
        .orderBy(desc(deliveryCosts.enteredAt), desc(deliveryCosts.receivedAt))
        .limit(1);
      const id = randomUUID();
      await tx.insert(deliveryCosts).values({
        id,
        tenantId: auth.tenantId,
        stationId: delivery.stationId,
        deliveryId,
        productCostPerUnitKobo: input.productCostPerUnitKobo,
        freightKobo: input.freightKobo,
        otherCostsKobo: input.otherCostsKobo,
        note: input.note,
        enteredBy: auth.userId,
        enteredAt: new Date(),
      });
      const text = (cost: typeof previous) =>
        cost
          ? {
              productCostPerUnitKobo: cost.productCostPerUnitKobo.toString(),
              freightKobo: cost.freightKobo.toString(),
              otherCostsKobo: cost.otherCostsKobo.toString(),
            }
          : null;
      await this.audit.record(tx, actorOf(auth), {
        action: 'delivery.cost',
        entityType: 'delivery',
        entityId: deliveryId,
        stationId: delivery.stationId,
        before: text(previous),
        after: { ...text(input)!, note: input.note, costId: id },
      });
    });
  }

  /** WET-04: a claim settled or written off, once, audited. */
  async decideClaim(auth: TenantAuth, claimId: string, input: ClaimDecision): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [claim] = await tx
        .select({ deliveryId: deliveryClaims.deliveryId, stationId: deliveryClaims.stationId })
        .from(deliveryClaims)
        .where(eq(deliveryClaims.id, claimId));
      if (!claim || !effectiveGrant(auth.assignments, 'supplier.manage', claim.stationId))
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such claim' });
      const [decided] = await tx
        .select({ status: deliveryClaimEvents.status })
        .from(deliveryClaimEvents)
        .where(eq(deliveryClaimEvents.claimId, claimId));
      if (decided)
        throw new ConflictException({
          code: 'ALREADY_DECIDED',
          message: `This claim was already ${decided.status === 'settled' ? 'settled' : 'written off'}.`,
        });
      const id = randomUUID();
      await tx.insert(deliveryClaimEvents).values({
        id,
        tenantId: auth.tenantId,
        claimId,
        status: input.status,
        amountKobo: input.amountKobo,
        note: input.note,
        decidedBy: auth.userId,
      });
      await this.audit.record(tx, actorOf(auth), {
        action: 'delivery.claim.decide',
        entityType: 'delivery_claim',
        entityId: claimId,
        stationId: claim.stationId,
        before: { status: 'open' },
        after: {
          status: input.status,
          amountKobo: input.amountKobo?.toString() ?? null,
          note: input.note,
          deliveryId: claim.deliveryId,
        },
      });
    });
  }

  /**
   * WET-03 to WET-06, WET-11: a station's deliveries between two trading days. Costs and averages only for
   * those who see costs (owners and accountants, `supplier.manage`); a storekeeper's stock-only reports
   * show the litres.
   */
  async list(
    auth: TenantAuth,
    query: { stationId: string; from: string; to: string },
  ): Promise<DeliveryList> {
    const notFound = new NotFoundException({ code: 'NOT_FOUND', message: 'No such station' });
    if (!effectiveGrant(auth.assignments, 'reports.station.view', query.stationId)) throw notFound;
    const seesCosts = effectiveGrant(auth.assignments, 'supplier.manage', query.stationId) !== null;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, query.stationId));
      if (!station) throw notFound;
      const rows = await tx
        .select({
          id: deliveries.id,
          tradingDay: deliveries.tradingDay,
          productId: deliveries.productId,
          productName: products.name,
          depot: deliveries.depot,
          supplier: deliveries.supplier,
          waybillNo: deliveries.waybillNo,
          truckNo: deliveries.truckNo,
          driverName: deliveries.driverName,
          sealNumbers: deliveries.sealNumbers,
          waybillMilli: deliveries.waybillMilli,
          receivedMilli: deliveries.receivedMilli,
          shortMilli: deliveries.shortMilli,
          dischargeStartedAt: deliveries.dischargeStartedAt,
          dischargeEndedAt: deliveries.dischargeEndedAt,
          createdBy: deliveries.createdBy,
        })
        .from(deliveries)
        .innerJoin(products, eq(products.id, deliveries.productId))
        .where(
          and(
            eq(deliveries.stationId, query.stationId),
            gte(deliveries.tradingDay, query.from),
            lte(deliveries.tradingDay, query.to),
          ),
        )
        .orderBy(desc(deliveries.dischargeEndedAt));
      const ids = rows.map((row) => row.id);
      if (ids.length === 0) return { stationId: query.stationId, seesCosts, deliveries: [] };

      const tankRows = await tx
        .select({
          deliveryId: deliveryTanks.deliveryId,
          tankId: deliveryTanks.tankId,
          tankName: tanks.name,
          receivedMilli: deliveryTanks.receivedMilli,
          soldDuringMilli: deliveryTanks.soldDuringMilli,
        })
        .from(deliveryTanks)
        .innerJoin(tanks, eq(tanks.id, deliveryTanks.tankId))
        .where(inArray(deliveryTanks.deliveryId, ids))
        .orderBy(asc(tanks.name));
      const claimRows = await tx
        .select({
          id: deliveryClaims.id,
          deliveryId: deliveryClaims.deliveryId,
          shortMilli: deliveryClaims.shortMilli,
          note: deliveryClaims.note,
          status: deliveryClaimEvents.status,
          amountKobo: deliveryClaimEvents.amountKobo,
          decisionNote: deliveryClaimEvents.note,
        })
        .from(deliveryClaims)
        .leftJoin(deliveryClaimEvents, eq(deliveryClaimEvents.claimId, deliveryClaims.id))
        .where(inArray(deliveryClaims.deliveryId, ids));
      const costs = seesCosts
        ? await this.costsOf(tx, query.stationId, [...new Set(rows.map((row) => row.productId))])
        : null;
      const nameOf = await namesOf(tx, [...new Set(rows.map((row) => row.createdBy))]);

      const items: DeliveryItem[] = rows.map((row) => {
        const claim = claimRows.find((item) => item.deliveryId === row.id);
        const cost = costs?.get(row.id);
        return {
          id: row.id,
          tradingDay: row.tradingDay,
          productId: row.productId,
          productName: row.productName,
          depot: row.depot,
          supplier: row.supplier,
          waybillNo: row.waybillNo,
          truckNo: row.truckNo,
          driverName: row.driverName,
          sealNumbers: row.sealNumbers,
          waybillMilli: row.waybillMilli.toString(),
          receivedMilli: row.receivedMilli.toString(),
          shortMilli: row.shortMilli.toString(),
          dischargeStartedAt: row.dischargeStartedAt.toISOString(),
          dischargeEndedAt: row.dischargeEndedAt.toISOString(),
          receivedBy: nameOf(row.createdBy),
          tanks: tankRows
            .filter((tank) => tank.deliveryId === row.id)
            .map((tank) => ({
              tankId: tank.tankId,
              tankName: tank.tankName,
              receivedMilli: tank.receivedMilli.toString(),
              soldDuringMilli: tank.soldDuringMilli.toString(),
            })),
          claim: claim
            ? {
                id: claim.id,
                shortMilli: claim.shortMilli.toString(),
                note: claim.note,
                status: (claim.status ?? 'open') as ClaimStatus,
                amountKobo: claim.amountKobo?.toString() ?? null,
                decisionNote: claim.decisionNote,
              }
            : null,
          cost:
            cost ??
            (seesCosts ? { latest: null, averageAfterMillikobo: null, costMissing: true } : null),
        };
      });
      return { stationId: query.stationId, seesCosts, deliveries: items };
    });
  }

  /**
   * BR-WET-06, WET-11: each delivery's latest cost and the average after it, per product, from every stock
   * change of the station's tanks of that product in the order they happened.
   * TODO(PRD-GAP) default (CTO, 26 Dec 2026): a cost added later moves the later averages; litres never.
   * A reopened shift's reversal counts when the sale it undoes did (asCounted), so a correction made before
   * or after a later delivery gives the same averages.
   */
  private async costsOf(tx: TenantTx, stationId: string, productIds: string[]) {
    const out = new Map<string, NonNullable<DeliveryItem['cost']>>();
    const all = await tx
      .select({
        id: deliveries.id,
        productId: deliveries.productId,
        waybillMilli: deliveries.waybillMilli,
        receivedMilli: deliveries.receivedMilli,
        at: deliveries.dischargeEndedAt,
      })
      .from(deliveries)
      .where(and(eq(deliveries.stationId, stationId), inArray(deliveries.productId, productIds)));
    const entries = await tx
      .select({
        deliveryId: deliveryCosts.deliveryId,
        productCostPerUnitKobo: deliveryCosts.productCostPerUnitKobo,
        freightKobo: deliveryCosts.freightKobo,
        otherCostsKobo: deliveryCosts.otherCostsKobo,
        enteredAt: deliveryCosts.enteredAt,
      })
      .from(deliveryCosts)
      .where(eq(deliveryCosts.stationId, stationId))
      .orderBy(desc(deliveryCosts.enteredAt), desc(deliveryCosts.receivedAt));
    const latestOf = new Map<string, (typeof entries)[number]>();
    for (const entry of entries)
      if (!latestOf.has(entry.deliveryId)) latestOf.set(entry.deliveryId, entry);
    const movements = await asCounted(
      tx,
      await tx
        .select({
          productId: tankLedger.productId,
          quantityMilli: tankLedger.quantityMilli,
          occurredAt: tankLedger.occurredAt,
          tradingDay: tankLedger.tradingDay,
          reversesId: tankLedger.reversesId,
        })
        .from(tankLedger)
        .where(
          and(
            eq(tankLedger.stationId, stationId),
            inArray(tankLedger.productId, productIds),
            ne(tankLedger.sourceType, 'delivery'),
          ),
        ),
    );

    for (const productId of productIds) {
      const landed = new Map<string, bigint>();
      const timeline: { at: Date; order: number; event: CostEvent }[] = [];
      for (const delivery of all.filter((row) => row.productId === productId)) {
        const latest = latestOf.get(delivery.id);
        const landedKobo = latest ? landedCostKobo(latest, delivery.waybillMilli) : null;
        if (landedKobo !== null) landed.set(delivery.id, landedKobo);
        timeline.push({
          at: delivery.at,
          order: 1,
          event: {
            kind: 'delivery',
            id: delivery.id,
            receivedMilli: delivery.receivedMilli,
            landedKobo,
          },
        });
      }
      for (const movement of movements.filter((row) => row.productId === productId))
        timeline.push({
          at: movement.occurredAt,
          order: 0,
          event: { kind: 'movement', quantityMilli: movement.quantityMilli },
        });
      timeline.sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order);
      for (const after of averageCosts(timeline.map((item) => item.event))) {
        const latest = latestOf.get(after.deliveryId);
        const delivery = all.find((row) => row.id === after.deliveryId)!;
        const landedKobo = landed.get(after.deliveryId);
        out.set(after.deliveryId, {
          latest:
            latest && landedKobo !== undefined
              ? {
                  productCostPerUnitKobo: latest.productCostPerUnitKobo.toString(),
                  freightKobo: latest.freightKobo.toString(),
                  otherCostsKobo: latest.otherCostsKobo.toString(),
                  landedKobo: landedKobo.toString(),
                  deliveredUnitCostMillikobo:
                    delivery.receivedMilli > 0n
                      ? deliveredUnitCostMillikobo(landedKobo, delivery.receivedMilli).toString()
                      : '0',
                  enteredAt: latest.enteredAt.toISOString(),
                }
              : null,
          averageAfterMillikobo: after.averageMillikobo?.toString() ?? null,
          costMissing: after.costMissing,
        });
      }
    }
    return out;
  }

  private async deliveryFor(tx: TenantTx, auth: TenantAuth, deliveryId: string) {
    const [delivery] = await tx
      .select({ stationId: deliveries.stationId })
      .from(deliveries)
      .where(eq(deliveries.id, deliveryId));
    if (!delivery || !effectiveGrant(auth.assignments, 'supplier.manage', delivery.stationId))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such delivery' });
    return delivery;
  }
}
