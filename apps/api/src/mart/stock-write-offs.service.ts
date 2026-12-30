import { Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import {
  and,
  desc,
  documents,
  eq,
  inArray,
  lte,
  products,
  stations,
  stockAdjustmentSettings,
  stockWriteOffs,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  adjustmentValue,
  DEFAULT_ADJUSTMENT_LIMIT_KOBO,
  effectiveGrant,
  isSelfApproval,
  positionAt,
  stationsWithPermission,
  withinApprovalLimit,
  writeOffNeedsApproval,
  type AdjustmentValue,
  type RoleAssignment,
  type WriteOffReason,
} from '@dip-ledger/domain';
import type {
  GoodsReceiptDecision,
  StockAdjustmentLimitInput,
  StockAdjustmentLimitRow,
  StockWriteOffInput,
  StockWriteOffRow,
  StockWriteOffStatus,
  SyncUploadEntry,
} from '@dip-ledger/contracts';
import { stockWriteOffUpload } from '@dip-ledger/contracts';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { namesOf, newRecord, tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { assertActiveStation, assertInScope, plain, refuse } from '../setup/setup-access.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { auditActorFor, SyncHandlerRegistry, type SyncContext } from '../sync/sync-handlers.js';
import { lockStationStock, postStock } from './stock-ledger.js';
import { stationEvents } from './stock-levels.service.js';

type WriteOff = typeof stockWriteOffs.$inferSelect;
type Decision = GoodsReceiptDecision;

const REQUEST = 'stock.writeoff.request' as const;
const APPROVE = 'stock.adjustment.approve' as const;
const SETTINGS = 'company.settings.manage' as const;

/**
 * INV-06, INV-07: the station's adjustment limit in force at a moment: the latest setting from before it,
 * else the PRD's default (₦20,000). A count or write-off is judged by the limit when it was submitted.
 */
export async function adjustmentLimitAt(
  tx: TenantTx,
  stationId: string,
  at: Date,
): Promise<bigint> {
  const [row] = await tx
    .select({ limitKobo: stockAdjustmentSettings.limitKobo })
    .from(stockAdjustmentSettings)
    .where(
      and(
        eq(stockAdjustmentSettings.stationId, stationId),
        lte(stockAdjustmentSettings.effectiveFrom, at),
      ),
    )
    .orderBy(desc(stockAdjustmentSettings.effectiveFrom))
    .limit(1);
  return row?.limitKobo ?? DEFAULT_ADJUSTMENT_LIMIT_KOBO;
}

/** What a new write-off is made of, from the back office, a phone or a damaged return. */
export interface NewWriteOff {
  id: string;
  tenantId: string;
  stationId: string;
  productId: string;
  quantityMilli: bigint;
  reason: WriteOffReason;
  note: string;
  /** POS-09: the damaged return line it records; then no stock leaves. */
  returnLineId?: string | null;
  requestedAt: Date;
  requestedBy: string;
  deviceId: string | null;
}

/**
 * INV-07: stock written off with a reason. It posts at once when worth no more than the station's limit at
 * its average cost then, else waits for a holder of stock.adjustment.approve who did not ask for it
 * (ROLE-03); theft and an item with no cost always wait (TODO(PRD-GAP), CTO default 28 Dec). Once posted it
 * is a `write_off` entry dated when it was asked for, so a count in between is corrected (CTO, 29 Dec). A
 * damaged return (POS-09) never came back into stock: its write-off records the loss and moves nothing.
 */
@Injectable()
export class StockWriteOffsService implements OnModuleInit {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    // INV-07: a write-off asked for on the phone, offline (P1.6 PR 5).
    this.handlers.register('stock_write_offs', {
      permission: REQUEST,
      entitlement: 'mart.pos',
      apply: (tx, entry, context) => this.requestFromDevice(tx, entry, context),
    });
  }

  /** INV-07: a write-off asked for in the back office, at the time it is sent. */
  request(auth: TenantAuth, input: StockWriteOffInput): Promise<StockWriteOffRow> {
    assertInScope(auth, REQUEST, input.stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, input.stationId);
      const [existing] = await tx
        .select()
        .from(stockWriteOffs)
        .where(eq(stockWriteOffs.id, input.id));
      if (existing) {
        if (existing.stationId !== input.stationId) refuse('DUPLICATE_ID', 'This id is taken');
        return this.row(tx, auth, existing);
      }
      const made = await this.create(
        tx,
        {
          id: input.id,
          tenantId: auth.tenantId,
          stationId: input.stationId,
          productId: input.productId,
          quantityMilli: BigInt(input.quantityMilli),
          reason: input.reason,
          note: input.note,
          requestedAt: new Date(),
          requestedBy: auth.userId,
          deviceId: null,
        },
        actorOf(auth),
      );
      return this.row(tx, auth, made);
    });
  }

  /**
   * INV-07, POS-09 and the till: makes the write-off inside the caller's transaction, values it, posts it
   * or asks for approval, and audits it. Takes the station's stock lock (shared).
   */
  async create(tx: TenantTx, input: NewWriteOff, actor: AuditActor): Promise<WriteOff> {
    const [item] = await tx
      .select({ id: products.id, kind: products.kind })
      .from(products)
      .where(eq(products.id, input.productId));
    if (!item || item.kind !== 'mart') throw new NotFoundException('No such shop item');
    await lockStationStock(tx, [input.stationId]);
    const events = await stationEvents(tx, input.stationId, [input.productId]);
    const position = positionAt(
      events.get(input.productId) ?? [],
      input.stationId,
      input.requestedAt,
    );
    const value = adjustmentValue([
      { quantityMilli: input.quantityMilli, averageMillikobo: position.averageMillikobo },
    ]);
    const limitKobo = await adjustmentLimitAt(tx, input.stationId, input.requestedAt);
    const waits = writeOffNeedsApproval(input.reason, value, limitKobo);
    const tradingDay = await tradingDayAt(tx, input.requestedAt);
    const now = new Date();
    const [made] = await tx
      .insert(stockWriteOffs)
      .values({
        id: input.id,
        tenantId: input.tenantId,
        stationId: input.stationId,
        productId: input.productId,
        quantityMilli: input.quantityMilli,
        reason: input.reason,
        note: input.note || null,
        returnLineId: input.returnLineId ?? null,
        status: waits ? 'pending_approval' : 'posted',
        requestedAt: input.requestedAt,
        requestedBy: input.requestedBy,
        tradingDay,
        deviceId: input.deviceId,
        limitKobo,
        averageMillikobo: position.averageMillikobo,
        valueKobo: value.costMissing ? null : value.valueKobo,
        ...(waits ? {} : { postedAt: now }),
      })
      .returning();
    if (waits) await this.askApprovers(tx, made!);
    else await this.post(tx, made!);
    await this.audit.record(tx, actor, {
      action: 'stock_write_off.request',
      entityType: 'stock_write_off',
      entityId: made!.id,
      stationId: made!.stationId,
      after: plain({
        productId: made!.productId,
        quantityMilli: made!.quantityMilli,
        reason: made!.reason,
        returnLineId: made!.returnLineId,
        status: made!.status,
        limitKobo,
        ...value,
      }),
      reason: input.note || null,
    });
    return made!;
  }

  list(
    auth: TenantAuth,
    stationId: string,
    status: StockWriteOffStatus | undefined,
  ): Promise<StockWriteOffRow[]> {
    assertInScope(auth, REQUEST, stationId);
    return this.listAt(auth, stationId, status ? [status] : undefined);
  }

  /** INV-07: what waits for a decision at the station, for whoever may approve. */
  toApprove(auth: TenantAuth, stationId: string): Promise<StockWriteOffRow[]> {
    assertInScope(auth, APPROVE, stationId);
    return this.listAt(auth, stationId, ['pending_approval']);
  }

  get(auth: TenantAuth, id: string): Promise<StockWriteOffRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const writeOff = await this.load(tx, id);
      if (!mayView(auth, writeOff.stationId)) throw new NotFoundException('No such write-off');
      return this.row(tx, auth, writeOff);
    });
  }

  /**
   * INV-07, ROLE-03: a write-off waiting for approval is approved, and stock leaves dated when it was asked
   * for, or rejected, and stock stays. Whoever asked does not decide it, unless they are an owner and
   * nobody else at the station may (BR-APR-04, "owner self-approved"). A manager approves up to the limit
   * in force when it was asked for, and never with the cost missing.
   */
  decide(auth: TenantAuth, id: string, input: Decision): Promise<StockWriteOffRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const writeOff = await this.load(tx, id, true);
      assertInScope(auth, APPROVE, writeOff.stationId);
      if (writeOff.status !== 'pending_approval')
        refuse('WRITE_OFF_NOT_WAITING', 'This write-off is not waiting for approval');
      const selfApproved = await this.mayDecide(tx, auth, writeOff);
      const approved = input.decision === 'approve';
      const value = valueOf(writeOff);
      const grant = effectiveGrant(auth.assignments, APPROVE, writeOff.stationId);
      if (
        approved &&
        grant?.qualifier === 'below_limit' &&
        !withinApprovalLimit(value, writeOff.limitKobo)
      )
        refuse(
          'ABOVE_YOUR_LIMIT',
          value.costMissing
            ? 'The item has no cost, so nobody can say it is within your limit: an owner or accountant decides'
            : 'This write-off is worth more than you may approve: an owner or accountant decides',
        );
      const now = new Date();
      const status: StockWriteOffStatus = approved ? 'posted' : 'rejected';
      const [decided] = await tx
        .update(stockWriteOffs)
        .set({
          status,
          decidedAt: now,
          decidedBy: auth.userId,
          decisionNote: input.note || null,
          ...(approved ? { postedAt: now } : {}),
        })
        .where(and(eq(stockWriteOffs.id, id), eq(stockWriteOffs.status, 'pending_approval')))
        .returning();
      if (approved) await this.post(tx, decided!);
      const name = (await namesOf(tx, [auth.userId]))(auth.userId);
      await this.notifications.raise(tx, {
        tenantId: writeOff.tenantId,
        stationId: writeOff.stationId,
        type: 'approval_decided',
        entityType: 'stock_write_off',
        entityId: id,
        dedupeKey: `approval_decided:stock_write_off:${id}`,
        params: {
          record: 'stock_write_off',
          decision: approved ? 'approve' : 'reject',
          ...(name ? { decidedBy: name } : {}),
          ...(input.note ? { comment: input.note } : {}),
        },
        to: writeOff.requestedBy === auth.userId ? [] : [writeOff.requestedBy],
      });
      await this.audit.record(tx, actorOf(auth), {
        action: `stock_write_off.${input.decision}`,
        entityType: 'stock_write_off',
        entityId: id,
        stationId: writeOff.stationId,
        before: { status: writeOff.status },
        after: plain({ status, selfApproved, ...value }),
        reason: selfApproved ? `owner self-approved: ${input.note}` : input.note || null,
      });
      return this.row(tx, auth, decided!);
    });
  }

  /** INV-06, INV-07: the station's limit now, for whoever approves or sets it. */
  limit(auth: TenantAuth, stationId: string): Promise<StockAdjustmentLimitRow> {
    if (!mayView(auth, stationId, [APPROVE, SETTINGS])) throw new NotFoundException('Not found');
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, stationId);
      return this.limitRow(tx, stationId);
    });
  }

  /**
   * INV-06, INV-07 (CTO, 29 Dec): only an owner (company.settings.manage) sets a station's limit. It holds
   * from now on, for what is submitted from now; the change is audited with the old and new limit.
   */
  setLimit(auth: TenantAuth, input: StockAdjustmentLimitInput): Promise<StockAdjustmentLimitRow> {
    assertInScope(auth, SETTINGS, input.stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, input.stationId);
      const now = new Date();
      const before = await adjustmentLimitAt(tx, input.stationId, now);
      const limitKobo = BigInt(input.limitKobo);
      if (before === limitKobo) return this.limitRow(tx, input.stationId);
      const [row] = await tx
        .insert(stockAdjustmentSettings)
        .values({
          tenantId: auth.tenantId,
          stationId: input.stationId,
          limitKobo,
          effectiveFrom: now,
          setBy: auth.userId,
        })
        .returning();
      await this.audit.record(tx, actorOf(auth), {
        action: 'stock_adjustment_limit.set',
        entityType: 'stock_adjustment_settings',
        entityId: row!.id,
        stationId: input.stationId,
        before: { limitKobo: before.toString() },
        after: { limitKobo: limitKobo.toString() },
      });
      return this.limitRow(tx, input.stationId);
    });
  }

  // -------------------------------------------------------------------------------------------------

  /** INV-07: a write-off from a phone, at its station, asked for when the phone made it (DEV-03). */
  private async requestFromDevice(
    tx: TenantTx,
    entry: SyncUploadEntry,
    context: SyncContext,
  ): Promise<void> {
    const upload = newRecord(entry, stockWriteOffUpload);
    const [existing] = await tx
      .select({ id: stockWriteOffs.id })
      .from(stockWriteOffs)
      .where(eq(stockWriteOffs.id, entry.id));
    if (existing) return;
    await assertActiveStation(tx, context.stationId);
    await this.create(
      tx,
      {
        id: entry.id,
        tenantId: context.tenantId,
        stationId: context.stationId,
        productId: upload.product_id,
        quantityMilli: BigInt(upload.quantity_milli),
        reason: upload.reason,
        note: upload.note,
        requestedAt: context.deviceAt,
        requestedBy: context.userId,
        deviceId: context.deviceId,
      },
      auditActorFor(context),
    );
  }

  /** Stock leaves, dated when it was asked for. A damaged return's write-off moves nothing. */
  private async post(tx: TenantTx, writeOff: WriteOff): Promise<void> {
    if (writeOff.returnLineId) return;
    await postStock(tx, [
      {
        tenantId: writeOff.tenantId,
        stationId: writeOff.stationId,
        productId: writeOff.productId,
        quantityMilli: -writeOff.quantityMilli,
        entryType: 'write_off',
        sourceId: writeOff.id,
        occurredAt: writeOff.requestedAt,
        tradingDay: writeOff.tradingDay,
      },
    ]);
  }

  /**
   * ROLE-03 (BR-APR-04): whoever asked may not decide it, unless they are an owner and nobody else at the
   * station may. Gives whether it is that owner's self-approval.
   */
  private async mayDecide(tx: TenantTx, auth: TenantAuth, writeOff: WriteOff): Promise<boolean> {
    if (!isSelfApproval({ approverUserId: auth.userId, raisedByUserId: writeOff.requestedBy }))
      return false;
    const isOwner = auth.assignments.some((each: RoleAssignment) => each.role === 'owner');
    const others = (await this.notifications.holders(tx, APPROVE, writeOff.stationId)).filter(
      (userId) => userId !== writeOff.requestedBy,
    );
    if (!isOwner || others.length > 0)
      refuse('OWN_WRITE_OFF', 'You asked for this write-off, so someone else must decide it');
    return true;
  }

  /** INV-07: tells those who may approve at the station, except whoever asked. */
  private async askApprovers(tx: TenantTx, writeOff: WriteOff): Promise<void> {
    const holders = await this.notifications.holders(tx, APPROVE, writeOff.stationId);
    const others = holders.filter((userId) => userId !== writeOff.requestedBy);
    const person = (await namesOf(tx, [writeOff.requestedBy]))(writeOff.requestedBy);
    await this.notifications.raise(tx, {
      tenantId: writeOff.tenantId,
      stationId: writeOff.stationId,
      type: 'approval_requested',
      entityType: 'stock_write_off',
      entityId: writeOff.id,
      dedupeKey: `approval_requested:stock_write_off:${writeOff.id}`,
      params: { record: 'stock_write_off', ...(person ? { person } : {}) },
      to: others.length > 0 ? others : holders,
    });
  }

  private async load(tx: TenantTx, id: string, forUpdate = false): Promise<WriteOff> {
    const query = tx.select().from(stockWriteOffs).where(eq(stockWriteOffs.id, id));
    const [writeOff] = forUpdate ? await query.for('update') : await query;
    if (!writeOff) throw new NotFoundException('No such write-off');
    return writeOff;
  }

  private listAt(
    auth: TenantAuth,
    stationId: string,
    statuses: StockWriteOffStatus[] | undefined,
  ): Promise<StockWriteOffRow[]> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw new NotFoundException('No such station');
      const found = await tx
        .select()
        .from(stockWriteOffs)
        .where(
          and(
            eq(stockWriteOffs.stationId, stationId),
            statuses ? inArray(stockWriteOffs.status, statuses) : undefined,
          ),
        )
        .orderBy(desc(stockWriteOffs.requestedAt), desc(stockWriteOffs.id))
        .limit(200);
      return this.rows(tx, auth, found);
    });
  }

  private async row(tx: TenantTx, auth: TenantAuth, writeOff: WriteOff): Promise<StockWriteOffRow> {
    return (await this.rows(tx, auth, [writeOff]))[0]!;
  }

  /** As the asker may see them: values only with supplier.manage (the 28 Dec prompt). */
  private async rows(
    tx: TenantTx,
    auth: TenantAuth,
    found: WriteOff[],
  ): Promise<StockWriteOffRow[]> {
    if (found.length === 0) return [];
    const items = await tx
      .select({ id: products.id, name: products.name, unit: products.unit })
      .from(products)
      .where(inArray(products.id, [...new Set(found.map((one) => one.productId))]));
    const itemOf = new Map(items.map((item) => [item.id, item]));
    const places = await tx
      .select({ id: stations.id, name: stations.name })
      .from(stations)
      .where(inArray(stations.id, [...new Set(found.map((one) => one.stationId))]));
    const placeOf = new Map(places.map((place) => [place.id, place.name]));
    const photos = await tx
      .select({ id: documents.id, entityId: documents.entityId })
      .from(documents)
      .where(
        and(
          eq(documents.entityType, 'write_off'),
          inArray(
            documents.entityId,
            found.map((one) => one.id),
          ),
        ),
      );
    const photoOf = new Map(photos.map((photo) => [photo.entityId, photo.id]));
    const people = await namesOf(
      tx,
      found.flatMap((one) => [one.requestedBy, ...(one.decidedBy ? [one.decidedBy] : [])]),
    );
    const rows: StockWriteOffRow[] = [];
    for (const one of found) {
      const seesValue = effectiveGrant(auth.assignments, 'supplier.manage', one.stationId) !== null;
      const grant = effectiveGrant(auth.assignments, APPROVE, one.stationId);
      let mayDecideNow = false;
      if (one.status === 'pending_approval' && grant) {
        const withinLimit =
          grant.qualifier !== 'below_limit' || withinApprovalLimit(valueOf(one), one.limitKobo);
        mayDecideNow =
          withinLimit &&
          (await this.mayDecide(tx, auth, one).then(
            () => true,
            () => false,
          ));
      }
      const item = itemOf.get(one.productId);
      rows.push({
        id: one.id,
        stationId: one.stationId,
        stationName: placeOf.get(one.stationId) ?? '',
        productId: one.productId,
        productName: item?.name ?? '',
        unit: item?.unit ?? '',
        quantityMilli: one.quantityMilli.toString(),
        reason: one.reason as WriteOffReason,
        note: one.note,
        fromReturn: one.returnLineId !== null,
        status: one.status as StockWriteOffStatus,
        requestedAt: one.requestedAt.toISOString(),
        requestedBy: one.requestedBy,
        requestedByName: people(one.requestedBy),
        decidedAt: one.decidedAt?.toISOString() ?? null,
        decidedByName: one.decidedBy ? people(one.decidedBy) : null,
        decisionNote: one.decisionNote,
        valueKobo: seesValue && one.valueKobo !== null ? one.valueKobo.toString() : null,
        costMissing: one.averageMillikobo === null,
        photoId: photoOf.get(one.id) ?? null,
        mayDecide: mayDecideNow,
      });
    }
    return rows;
  }

  private async limitRow(tx: TenantTx, stationId: string): Promise<StockAdjustmentLimitRow> {
    const [row] = await tx
      .select()
      .from(stockAdjustmentSettings)
      .where(
        and(
          eq(stockAdjustmentSettings.stationId, stationId),
          lte(stockAdjustmentSettings.effectiveFrom, new Date()),
        ),
      )
      .orderBy(desc(stockAdjustmentSettings.effectiveFrom))
      .limit(1);
    return {
      stationId,
      limitKobo: (row?.limitKobo ?? DEFAULT_ADJUSTMENT_LIMIT_KOBO).toString(),
      set: row !== undefined,
      effectiveFrom: row?.effectiveFrom.toISOString() ?? null,
      setByName: row ? (await namesOf(tx, [row.setBy]))(row.setBy) : null,
    };
  }
}

/** INV-07: the write-off's value as stored when it was asked for. */
function valueOf(writeOff: WriteOff): AdjustmentValue {
  return {
    valueKobo: writeOff.valueKobo ?? 0n,
    costMissing: writeOff.averageMillikobo === null,
  };
}

function mayView(
  auth: TenantAuth,
  stationId: string,
  permissions: readonly (
    'stock.writeoff.request' | 'stock.adjustment.approve' | 'company.settings.manage'
  )[] = [REQUEST, APPROVE],
): boolean {
  return permissions.some((permission) => {
    const where = stationsWithPermission(auth.assignments, permission);
    return where === 'all' || where.includes(stationId);
  });
}
