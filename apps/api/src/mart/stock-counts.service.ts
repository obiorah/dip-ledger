import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import {
  and,
  asc,
  barcodes,
  desc,
  eq,
  inArray,
  isNull,
  productCategories,
  products,
  sql,
  stations,
  stockCountEntries,
  stockCountItems,
  stockCountLines,
  stockCounts,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  adjustmentValue,
  countItemOutcome,
  countNeedsApproval,
  divideHalfUp,
  withinApprovalLimit,
  effectiveGrant,
  isSelfApproval,
  stationsWithPermission,
  type AdjustmentValue,
  type CountEntry,
  type CountItemOutcome,
  type RoleAssignment,
} from '@dip-ledger/domain';
import type {
  StockCountDecision,
  StockCountDetail,
  StockCountEntryInput,
  StockCountItemRow,
  StockCountRow,
  StockCountStartInput,
  StockCountStatus,
  SyncUploadEntry,
} from '@dip-ledger/contracts';
import { stockCountEntryUpload } from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { namesOf, newRecord, tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { assertActiveStation, assertInScope, plain, refuse } from '../setup/setup-access.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { lockStationStock, postStock } from './stock-ledger.js';
import { positionOf, positionsAt, positionsAtMoments } from './stock-positions.js';
import { stockOverlaps, waitingGoods } from './stock-overlaps.js';
import { adjustmentLimitAt } from './stock-write-offs.service.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../sync/sync-handlers.js';
import type { AuditActor } from '../audit/audit.service.js';

type Count = typeof stockCounts.$inferSelect;
type Entry = typeof stockCountEntries.$inferSelect;

const COUNT = 'stock.count' as const;
const APPROVE = 'stock.adjustment.approve' as const;
/** Counts whose items no other count may take: still counting, or waiting to post. */
const OPEN: StockCountStatus[] = ['open', 'pending_approval'];
/** A count's items are written in parts of this size. */
const CHUNK = 1000;
/** A device's clock may run this far ahead of, or behind, the server's (DEV-03). */
const CLOCK_SLACK_MS = 5 * 60 * 1000;

/** Who adds figures: a counter in the back office, or on a phone (DEV-03). */
interface Counter {
  userId: string;
  deviceId: string | null;
  actor: AuditActor;
  fromDevice: boolean;
}

/** One item of a count, worked out from its entries and the ledger. */
interface Worked {
  productId: string;
  outcome: CountItemOutcome;
  counters: number;
  systemMilli: bigint | null;
  /** The cost of one base unit the difference is valued at (millikobo); null is "Cost missing". */
  valueAtMillikobo: bigint | null;
  /** On an opening count: the cost typed for the figure that stands (millikobo), or null. */
  openingCostMillikobo: bigint | null;
  /** The item's average cost at the station when it was counted (millikobo); null when never received. */
  averageMillikobo: bigint | null;
}

/**
 * INV-05, INV-06, BR-MRT-05: stock counts. A count is full (every shop item at the station) or cycle (a
 * category, or chosen items); its items are fixed when it starts. Counters type or scan what they find,
 * blind: nobody sees what the ledger says, or another counter's figures, while it is open. Each figure
 * keeps when it was counted, and an item's difference is what was counted less what the ledger says for
 * that moment, so the mart never closes for a count: a sale during it is not a difference. Differences
 * worth more than the limit, without their signs, wait for a holder of stock.adjustment.approve who did not
 * count, start or submit it (ROLE-03); a manager may approve up to the limit only. Posting writes one line
 * per item counted and a `count` entry for each difference, dated when it was counted; a sale that reaches
 * the ledger later but happened before is corrected then (postStock). An opening count brings in first
 * stock at the cost typed (TODO(PRD-GAP), CTO default 28 Dec 2026).
 */
@Injectable()
export class StockCountsService implements OnModuleInit {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    // INV-05, INV-06: counting on the phone, offline (P1.6 PR 4b).
    this.handlers.register('stock_count_entries', {
      permission: COUNT,
      entitlement: 'mart.pos',
      apply: (tx, entry, context) => this.enterFromDevice(tx, entry, context),
    });
  }

  /** INV-05: starts a count at a station, fixing the items it covers and what the ledger says now. */
  start(auth: TenantAuth, input: StockCountStartInput): Promise<StockCountDetail> {
    assertInScope(auth, COUNT, input.stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, input.stationId);
      if (input.opening && input.kind !== 'full')
        throw new BadRequestException({
          code: 'INVALID_RECORD',
          message: 'Opening stock is a full count.',
        });
      const id = input.id ?? randomUUID();
      const [existing] = await tx.select().from(stockCounts).where(eq(stockCounts.id, id));
      if (existing) return this.detail(tx, auth, existing);
      const items = await this.scope(tx, input);
      if (items.length === 0)
        throw new BadRequestException({
          code: 'NO_ITEMS',
          message: 'There are no shop items to count here.',
        });
      const busy = await tx
        .select({ productId: stockCountItems.productId })
        .from(stockCountItems)
        .innerJoin(
          stockCounts,
          and(
            eq(stockCounts.tenantId, stockCountItems.tenantId),
            eq(stockCounts.id, stockCountItems.countId),
          ),
        )
        .where(
          and(
            eq(stockCounts.stationId, input.stationId),
            inArray(stockCounts.status, OPEN),
            inArray(
              stockCountItems.productId,
              items.map((item) => item.id),
            ),
          ),
        )
        .limit(1);
      if (busy.length > 0)
        refuse(
          'COUNT_OPEN',
          'Another count of some of these items is still open here: finish or cancel it first',
        );
      const now = new Date();
      const tradingDay = await tradingDayAt(tx, now);
      const [count] = await tx
        .insert(stockCounts)
        .values({
          id,
          tenantId: auth.tenantId,
          stationId: input.stationId,
          kind: input.kind,
          opening: input.opening,
          categoryId: input.categoryId,
          doubleCount: input.doubleCount,
          recountDifferences: input.recountDifferences,
          note: input.note,
          status: 'open',
          startedAt: now,
          startedBy: auth.userId,
          tradingDay,
        })
        .returning();
      const positions = await positionsAt(tx, input.stationId, { until: now });
      const rows = items.map((item) => ({
        tenantId: auth.tenantId,
        stationId: input.stationId,
        countId: id,
        productId: item.id,
        startOnHandMilli: positionOf(positions, item.id).onHandMilli,
      }));
      for (let from = 0; from < rows.length; from += CHUNK)
        await tx.insert(stockCountItems).values(rows.slice(from, from + CHUNK));
      await this.audit.record(tx, actorOf(auth), {
        action: 'stock_count.start',
        entityType: 'stock_count',
        entityId: id,
        stationId: input.stationId,
        after: plain({ ...count, items: rows.length }),
      });
      return this.detail(tx, auth, count!);
    });
  }

  /** INV-05: a station's counts, newest first. */
  list(
    auth: TenantAuth,
    stationId: string,
    status: StockCountStatus | undefined,
  ): Promise<StockCountRow[]> {
    assertInScope(auth, COUNT, stationId);
    return this.listAt(auth, stationId, status ? [status] : undefined);
  }

  /**
   * INV-05: the categories a cycle count may cover, for whoever counts (a storekeeper has no catalogue
   * set-up permission, so the catalogue's own options are closed to them). Archived ones are left out.
   */
  categories(auth: TenantAuth): Promise<{ id: string; name: string }[]> {
    return this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .select({ id: productCategories.id, name: productCategories.name })
        .from(productCategories)
        .where(isNull(productCategories.archivedAt))
        .orderBy(asc(productCategories.name)),
    );
  }

  /** INV-06: the counts waiting at a station, for whoever may approve them there. */
  toApprove(auth: TenantAuth, stationId: string): Promise<StockCountRow[]> {
    assertInScope(auth, APPROVE, stationId);
    return this.listAt(auth, stationId, ['pending_approval']);
  }

  /** A count with its items: blind while it is open (INV-06). */
  get(auth: TenantAuth, id: string): Promise<StockCountDetail> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const count = await this.load(tx, id);
      if (!mayView(auth, count.stationId)) throw new NotFoundException('No such count');
      return this.detail(tx, auth, count);
    });
  }

  /**
   * INV-06: figures from one counter. A recount (round 2) only for an item that needs one. The id is the
   * maker's, so sending the same figure twice adds it once.
   */
  addEntries(
    auth: TenantAuth,
    id: string,
    entries: StockCountEntryInput[],
  ): Promise<StockCountDetail> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const count = await this.load(tx, id, true);
      assertInScope(auth, COUNT, count.stationId);
      await this.enter(tx, count, entries, {
        userId: auth.userId,
        deviceId: null,
        actor: actorOf(auth),
        fromDevice: false,
      });
      return this.detail(tx, auth, count);
    });
  }

  /**
   * INV-06: one figure counted on a phone, offline, through /sync/upload (DEV-03: the counter is whoever was
   * signed in when it was typed). The same checks as the back office; a refusal, such as a count closed in
   * the meantime, is kept for "Needs attention" (DEV-09), never dropped.
   */
  private async enterFromDevice(
    tx: TenantTx,
    entry: SyncUploadEntry,
    context: SyncContext,
  ): Promise<void> {
    const upload = newRecord(entry, stockCountEntryUpload);
    const [count] = await tx
      .select()
      .from(stockCounts)
      .where(eq(stockCounts.id, upload.count_id))
      .for('update');
    if (!count || count.stationId !== context.stationId)
      throw new SyncRejection('NOT_FOUND', 'This count is not at this station');
    await this.enter(
      tx,
      count,
      [
        {
          id: entry.id,
          productId: upload.product_id,
          round: upload.round,
          countedMilli: upload.counted_milli,
          countedAt: upload.counted_at,
          unitCostKobo: upload.unit_cost_kobo,
        },
      ],
      {
        userId: context.userId,
        deviceId: context.deviceId,
        actor: auditActorFor(context),
        fromDevice: true,
      },
    );
  }

  /** INV-06: checks and adds one counter's figures to an open count (locked by the caller). */
  private async enter(
    tx: TenantTx,
    count: Count,
    entries: StockCountEntryInput[],
    by: Counter,
  ): Promise<void> {
    const no = (code: string, message: string, conflict = false): never => {
      if (by.fromDevice) throw new SyncRejection(code, message);
      if (conflict) refuse(code, message);
      throw new BadRequestException({ code, message });
    };
    if (count.status !== 'open') no('COUNT_NOT_OPEN', 'This count is no longer open', true);
    const id = count.id;
    const now = new Date();
    const inScope = new Set(
      (
        await tx
          .select({ productId: stockCountItems.productId })
          .from(stockCountItems)
          .where(
            and(
              eq(stockCountItems.countId, id),
              inArray(
                stockCountItems.productId,
                entries.map((entry) => entry.productId),
              ),
            ),
          )
      ).map((row) => row.productId),
    );
    const recounting = entries.some((entry) => entry.round === 2)
      ? await this.work(tx, count)
      : null;
    const rows = entries.map((entry) => {
      if (!inScope.has(entry.productId)) no('NOT_IN_COUNT', 'An item is not in this count.');
      const typedAt = entry.countedAt ? new Date(entry.countedAt) : now;
      // DEV-03 (CTO, 29 Dec): a phone's clock may run a little behind the server's. A figure up to 5
      // minutes before the count started is taken, dated at the start of the count.
      if (
        typedAt.getTime() < count.startedAt.getTime() - CLOCK_SLACK_MS ||
        typedAt.getTime() > now.getTime() + CLOCK_SLACK_MS
      )
        no('INVALID_RECORD', 'An item was counted before the count started, or in the future.');
      const countedAt = typedAt < count.startedAt ? count.startedAt : typedAt;
      if (entry.unitCostKobo !== null && !count.opening)
        no('INVALID_RECORD', 'A cost is typed on an opening count only.');
      if (
        entry.round === 2 &&
        recounting!.find((item) => item.productId === entry.productId)?.outcome.state !== 'recount'
      )
        no('NO_RECOUNT', 'This item does not need a recount', true);
      return {
        id: entry.id,
        tenantId: count.tenantId,
        stationId: count.stationId,
        countId: id,
        productId: entry.productId,
        round: entry.round,
        countedMilli: BigInt(entry.countedMilli),
        countedAt,
        countedBy: by.userId,
        unitCostKobo: entry.unitCostKobo === null ? null : BigInt(entry.unitCostKobo),
        deviceId: by.deviceId,
      };
    });
    const added = await tx
      .insert(stockCountEntries)
      .values(rows)
      .onConflictDoNothing({ target: stockCountEntries.id })
      .returning({ id: stockCountEntries.id });
    if (added.length > 0)
      await this.audit.record(tx, by.actor, {
        action: 'stock_count.enter',
        entityType: 'stock_count',
        entityId: id,
        stationId: count.stationId,
        after: plain({ entries: rows.filter((row) => added.some((one) => one.id === row.id)) }),
      });
  }

  /**
   * INV-06: counting is finished. Every item counted must stand (a double count has two figures, a
   * recount is done); an item nobody counted is left as it is (TODO(PRD-GAP): an uncounted item of a full
   * count keeps its stock, rather than being counted as none). Posts, or waits for approval when the
   * differences are worth more than the limit or an item has no cost.
   */
  submit(auth: TenantAuth, id: string): Promise<StockCountDetail> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const count = await this.load(tx, id, true);
      assertInScope(auth, COUNT, count.stationId);
      if (count.status !== 'open') refuse('COUNT_NOT_OPEN', 'This count is no longer open');
      await lockStationStock(tx, [count.stationId], true);
      const worked = await this.work(tx, count);
      const waiting = worked.filter(
        (item) => item.outcome.state === 'second_count' || item.outcome.state === 'recount',
      );
      if (waiting.length > 0)
        refuse(
          'COUNT_NOT_DONE',
          `${waiting.length} ${waiting.length === 1 ? 'item needs' : 'items need'} another count first`,
        );
      if (!worked.some((item) => item.outcome.state === 'ready'))
        refuse('COUNT_EMPTY', 'Nothing has been counted yet');
      const value = valueOf(worked);
      const now = new Date();
      // INV-06 (CTO, 29 Dec): the station's limit in force when it is submitted decides. An opening count
      // always waits for approval, whatever its value.
      const limitKobo = await adjustmentLimitAt(tx, count.stationId, now);
      const waits = countNeedsApproval(value, limitKobo, count.opening);
      await tx
        .update(stockCounts)
        .set({
          status: waits ? 'pending_approval' : 'posted',
          submittedAt: now,
          submittedBy: auth.userId,
          ...(waits ? {} : { postedAt: now }),
        })
        .where(and(eq(stockCounts.id, id), eq(stockCounts.status, 'open')));
      if (waits) await this.askApprovers(tx, count, auth.userId);
      else await this.post(tx, count, worked);
      await this.audit.record(tx, actorOf(auth), {
        action: 'stock_count.submit',
        entityType: 'stock_count',
        entityId: id,
        stationId: count.stationId,
        before: { status: count.status },
        after: plain({ status: waits ? 'pending_approval' : 'posted', ...value }),
      });
      return this.detail(tx, auth, await this.load(tx, id));
    });
  }

  /**
   * INV-06, ROLE-03: a count waiting for approval is approved, and its differences post, dated when each
   * item was counted, or rejected, and stock stays as it was. Nobody who started, counted or submitted it
   * decides it; only a sole owner with nobody else to ask may, labelled "owner self-approved" (BR-APR-04). A
   * manager approves up to the limit only, and never with a cost missing: its value is unknown, so an owner
   * or accountant decides (CTO, 29 Dec).
   */
  decide(auth: TenantAuth, id: string, input: StockCountDecision): Promise<StockCountDetail> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const count = await this.load(tx, id, true);
      assertInScope(auth, APPROVE, count.stationId);
      if (count.status !== 'pending_approval')
        refuse('COUNT_NOT_WAITING', 'This count is not waiting for approval');
      const selfApproved = await this.mayDecide(tx, auth, count);
      const approved = input.decision === 'approve';
      let value: AdjustmentValue | null = null;
      let worked: Worked[] = [];
      if (approved) {
        await lockStationStock(tx, [count.stationId], true);
        worked = await this.work(tx, count);
        if (
          worked.some(
            (item) => item.outcome.state === 'second_count' || item.outcome.state === 'recount',
          )
        )
          refuse(
            'COUNT_CHANGED',
            'Sales since it was submitted mean some items need counting again: reject it and count again',
          );
        value = valueOf(worked);
        const grant = effectiveGrant(auth.assignments, APPROVE, count.stationId);
        if (
          grant?.qualifier === 'below_limit' &&
          !withinApprovalLimit(
            value,
            await adjustmentLimitAt(tx, count.stationId, count.submittedAt ?? new Date()),
          )
        )
          refuse(
            'ABOVE_YOUR_LIMIT',
            value.costMissing
              ? 'An item has no cost, so nobody can say it is within your limit: an owner or accountant decides'
              : 'These differences are worth more than you may approve: an owner or accountant decides',
          );
      }
      const now = new Date();
      const status: StockCountStatus = approved ? 'posted' : 'rejected';
      await tx
        .update(stockCounts)
        .set({
          status,
          decidedAt: now,
          decidedBy: auth.userId,
          decisionNote: input.note || null,
          ...(approved ? { postedAt: now } : {}),
        })
        .where(and(eq(stockCounts.id, id), eq(stockCounts.status, 'pending_approval')));
      if (approved) await this.post(tx, count, worked);
      const name = (await namesOf(tx, [auth.userId]))(auth.userId);
      const tell = [...new Set([count.startedBy, count.submittedBy])].filter(
        (userId): userId is string => userId !== null && userId !== auth.userId,
      );
      await this.notifications.raise(tx, {
        tenantId: count.tenantId,
        stationId: count.stationId,
        type: 'approval_decided',
        entityType: 'stock_count',
        entityId: id,
        dedupeKey: `approval_decided:stock_count:${id}`,
        params: {
          record: 'stock_count',
          decision: approved ? 'approve' : 'reject',
          ...(name ? { decidedBy: name } : {}),
          ...(input.note ? { comment: input.note } : {}),
        },
        to: tell,
      });
      await this.audit.record(tx, actorOf(auth), {
        action: `stock_count.${input.decision}`,
        entityType: 'stock_count',
        entityId: id,
        stationId: count.stationId,
        before: { status: count.status },
        after: plain({ status, selfApproved, ...(value ?? {}) }),
        reason: selfApproved ? `owner self-approved: ${input.note}` : input.note || null,
      });
      return this.detail(tx, auth, await this.load(tx, id));
    });
  }

  /** An open count is given up, with a reason: nothing it counted enters the ledger. */
  cancel(auth: TenantAuth, id: string, reason: string): Promise<StockCountDetail> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const count = await this.load(tx, id, true);
      assertInScope(auth, COUNT, count.stationId);
      if (count.status !== 'open') refuse('COUNT_NOT_OPEN', 'Only an open count can be cancelled');
      await tx
        .update(stockCounts)
        .set({
          status: 'cancelled',
          decidedAt: new Date(),
          decidedBy: auth.userId,
          decisionNote: reason,
        })
        .where(and(eq(stockCounts.id, id), eq(stockCounts.status, 'open')));
      await this.audit.record(tx, actorOf(auth), {
        action: 'stock_count.cancel',
        entityType: 'stock_count',
        entityId: id,
        stationId: count.stationId,
        before: { status: count.status },
        after: { status: 'cancelled' },
        reason,
      });
      return this.detail(tx, auth, await this.load(tx, id));
    });
  }

  // -------------------------------------------------------------------------------------------------

  /** INV-05: the items a new count covers: every active shop item, a category's, or those chosen. */
  private async scope(tx: TenantTx, input: StockCountStartInput) {
    const where = [eq(products.kind, 'mart'), isNull(products.archivedAt)];
    if (input.categoryId) {
      const [category] = await tx
        .select({ id: productCategories.id })
        .from(productCategories)
        .where(eq(productCategories.id, input.categoryId));
      if (!category) throw new NotFoundException('No such category');
      where.push(eq(products.categoryId, input.categoryId));
    }
    if (input.kind === 'cycle' && input.productIds.length > 0)
      where.push(inArray(products.id, [...new Set(input.productIds)]));
    const items = await tx
      .select({ id: products.id })
      .from(products)
      .where(and(...where));
    if (input.productIds.length > 0 && items.length !== new Set(input.productIds).size)
      throw new BadRequestException({
        code: 'NO_SUCH_ITEM',
        message: 'An item is not an active shop item.',
      });
    return items;
  }

  /** The count, or 404: RLS hides another business's. */
  private async load(tx: TenantTx, id: string, forUpdate = false): Promise<Count> {
    const query = tx.select().from(stockCounts).where(eq(stockCounts.id, id));
    const [count] = forUpdate ? await query.for('update') : await query;
    if (!count) throw new NotFoundException('No such count');
    return count;
  }

  private async entriesOf(tx: TenantTx, countId: string): Promise<Entry[]> {
    return tx
      .select()
      .from(stockCountEntries)
      .where(eq(stockCountEntries.countId, countId))
      .orderBy(asc(stockCountEntries.countedAt), asc(stockCountEntries.id));
  }

  /** Every item of the count, where it stands now against the ledger (BR-MRT-05). */
  private async work(tx: TenantTx, count: Count, entries?: Entry[]): Promise<Worked[]> {
    const items = await tx
      .select({ productId: stockCountItems.productId })
      .from(stockCountItems)
      .where(eq(stockCountItems.countId, count.id));
    const all = entries ?? (await this.entriesOf(tx, count.id));
    const byItem = byProduct(all);
    const positionAt = await positionsAtMoments(
      tx,
      count.stationId,
      all.map((entry) => ({ productId: entry.productId, at: entry.countedAt })),
    );
    const options = {
      doubleCount: count.doubleCount,
      recountDifferences: count.recountDifferences,
    };
    return items.map(({ productId }) => {
      const own = byItem.get(productId) ?? [];
      const outcome = countItemOutcome(
        own.map(asCountEntry),
        options,
        (at) => positionAt(productId, at).onHandMilli,
      );
      const counters = new Set(own.filter((one) => one.round === 1).map((one) => one.countedBy))
        .size;
      const standing = outcome.entry;
      if (!standing)
        return {
          productId,
          outcome,
          counters,
          systemMilli: null,
          valueAtMillikobo: null,
          openingCostMillikobo: null,
          averageMillikobo: null,
        };
      const position = positionAt(productId, standing.countedAt);
      // On an opening count, the cost typed with the figure that stands, else the latest one typed.
      const typed = count.opening
        ? (standing.unitCostKobo ??
          [...own].reverse().find((one) => one.unitCostKobo !== null)?.unitCostKobo ??
          null)
        : null;
      const openingCostMillikobo = typed === null ? null : typed * 1000n;
      return {
        productId,
        outcome,
        counters,
        systemMilli: position.onHandMilli,
        // CTO, 29 Dec: a difference is valued at the item's average when it has one, and at the cost typed
        // only when it has none, so a low typed cost cannot make a difference look worthless.
        valueAtMillikobo: position.averageMillikobo ?? openingCostMillikobo,
        openingCostMillikobo,
        averageMillikobo: position.averageMillikobo,
      };
    });
  }

  /**
   * INV-01, BR-MRT-05: the count enters the ledger. One line per item counted, and an entry for each
   * difference, dated when the item was counted. On an opening count, stock found enters as `opening` at
   * the cost typed (no cost: "Cost missing"); less than the ledger says is a `count`. The caller holds the
   * station's stock lock alone, and `worked` was taken under it.
   */
  private async post(tx: TenantTx, count: Count, worked: Worked[]): Promise<void> {
    const lines = worked.flatMap((item) => {
      const standing = item.outcome.entry;
      if (item.outcome.state !== 'ready' || !standing) return [];
      return [
        {
          id: randomUUID(),
          tenantId: count.tenantId,
          stationId: count.stationId,
          countId: count.id,
          productId: item.productId,
          countedMilli: standing.countedMilli,
          countedAt: standing.countedAt,
          systemMilli: item.systemMilli!,
          differenceMilli: item.outcome.differenceMilli!,
          averageMillikobo: item.valueAtMillikobo,
          costMillikobo: item.openingCostMillikobo,
        },
      ];
    });
    for (let from = 0; from < lines.length; from += CHUNK)
      await tx.insert(stockCountLines).values(lines.slice(from, from + CHUNK));
    const days = new Map<number, string>();
    const dayOf = async (at: Date) => {
      const key = at.getTime();
      if (!days.has(key)) days.set(key, await tradingDayAt(tx, at));
      return days.get(key)!;
    };
    const entries = [];
    for (const line of lines) {
      if (line.differenceMilli === 0n) continue;
      entries.push({
        tenantId: count.tenantId,
        stationId: count.stationId,
        productId: line.productId,
        quantityMilli: line.differenceMilli,
        entryType:
          count.opening && line.differenceMilli > 0n ? ('opening' as const) : ('count' as const),
        sourceId: line.id,
        countLineId: line.id,
        occurredAt: line.countedAt,
        tradingDay: await dayOf(line.countedAt),
      });
    }
    for (let from = 0; from < entries.length; from += CHUNK)
      await postStock(tx, entries.slice(from, from + CHUNK));
  }

  /** Everyone who started, counted or submitted the count: none of them decides it (ROLE-03). */
  private async involved(tx: TenantTx, count: Count): Promise<Set<string>> {
    const counters = await tx
      .selectDistinct({ userId: stockCountEntries.countedBy })
      .from(stockCountEntries)
      .where(eq(stockCountEntries.countId, count.id));
    return new Set(
      [count.startedBy, count.submittedBy, ...counters.map((row) => row.userId)].filter(
        (userId): userId is string => userId !== null,
      ),
    );
  }

  /**
   * ROLE-03 (BR-APR-04): whoever took part may not decide it, unless they are an owner and nobody else at
   * the station may. Gives whether it is that owner's self-approval.
   */
  private async mayDecide(tx: TenantTx, auth: TenantAuth, count: Count): Promise<boolean> {
    const people = await this.involved(tx, count);
    const own = [...people].some((userId) =>
      isSelfApproval({ approverUserId: auth.userId, raisedByUserId: userId }),
    );
    if (!own) return false;
    const isOwner = auth.assignments.some((each: RoleAssignment) => each.role === 'owner');
    const others = (await this.notifications.holders(tx, APPROVE, count.stationId)).filter(
      (userId) => !people.has(userId),
    );
    if (!isOwner || others.length > 0)
      refuse('OWN_COUNT', 'You took part in this count, so someone else must decide it');
    return true;
  }

  /** INV-06: tells those who may approve the count at its station, except those who took part. */
  private async askApprovers(tx: TenantTx, count: Count, submittedBy: string) {
    const people = await this.involved(tx, { ...count, submittedBy });
    const holders = await this.notifications.holders(tx, APPROVE, count.stationId);
    const others = holders.filter((userId) => !people.has(userId));
    const person = (await namesOf(tx, [submittedBy]))(submittedBy);
    await this.notifications.raise(tx, {
      tenantId: count.tenantId,
      stationId: count.stationId,
      type: 'approval_requested',
      entityType: 'stock_count',
      entityId: count.id,
      dedupeKey: `approval_requested:stock_count:${count.id}`,
      params: { record: 'stock_count', ...(person ? { person } : {}) },
      to: others.length > 0 ? others : holders,
    });
  }

  private async listAt(
    auth: TenantAuth,
    stationId: string,
    statuses: StockCountStatus[] | undefined,
  ): Promise<StockCountRow[]> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw new NotFoundException('No such station');
      const counts = await tx
        .select()
        .from(stockCounts)
        .where(
          and(
            eq(stockCounts.stationId, stationId),
            statuses ? inArray(stockCounts.status, statuses) : undefined,
          ),
        )
        .orderBy(desc(stockCounts.startedAt), desc(stockCounts.id))
        .limit(100);
      const rows: StockCountRow[] = [];
      for (const count of counts) {
        const detail: Partial<StockCountDetail> = await this.detail(tx, auth, count, false);
        delete detail.items;
        delete detail.overlaps;
        rows.push(detail as StockCountRow);
      }
      return rows;
    });
  }

  /**
   * The count as the asker may see it. While open: each item's state, how many have counted it and the
   * asker's own figures, nothing else (INV-06, blind). Once submitted: the figure that stands, what the
   * ledger says and the difference, live while it waits and as posted after; values with supplier.manage.
   * Without items (a list), only what needs no replay of the ledger.
   */
  private async detail(
    tx: TenantTx,
    auth: TenantAuth,
    count: Count,
    withItems = true,
  ): Promise<StockCountDetail> {
    const seesValue = effectiveGrant(auth.assignments, 'supplier.manage', count.stationId) !== null;
    const entries = await this.entriesOf(tx, count.id);
    const blind = count.status === 'open' || count.status === 'cancelled';
    const live = count.status === 'pending_approval' || (withItems && count.status === 'rejected');
    let items: StockCountItemRow[] = [];
    let itemCount: number;
    let countedCount: number;
    let value: AdjustmentValue | null = null;
    let worked: Worked[] | null = null;
    const names = withItems
      ? await tx
          .select({ id: products.id, name: products.name, unit: products.unit })
          .from(stockCountItems)
          .innerJoin(products, eq(products.id, stockCountItems.productId))
          .where(eq(stockCountItems.countId, count.id))
      : [];
    const nameOf = new Map(names.map((item) => [item.id, item]));
    const entriesOf = byProduct(entries);
    // INV-05: an item is found by scanning its barcode as well as by its name.
    const codes = new Map<string, string[]>();
    if (withItems)
      for (const row of await tx
        .select({ productId: barcodes.productId, code: barcodes.code })
        .from(barcodes)
        .innerJoin(
          stockCountItems,
          and(
            eq(stockCountItems.tenantId, barcodes.tenantId),
            eq(stockCountItems.productId, barcodes.productId),
          ),
        )
        .where(eq(stockCountItems.countId, count.id)))
        codes.set(row.productId, [...(codes.get(row.productId) ?? []), row.code]);
    if (count.status === 'posted') {
      const lines = await tx
        .select()
        .from(stockCountLines)
        .where(eq(stockCountLines.countId, count.id));
      value = adjustmentValue(
        lines.map((line) => ({
          quantityMilli: line.differenceMilli,
          averageMillikobo: line.averageMillikobo,
        })),
      );
      const lineOf = new Map(lines.map((line) => [line.productId, line]));
      items = names.map((item) => {
        const line = lineOf.get(item.id);
        return {
          ...itemBase(item, entriesOf.get(item.id) ?? [], auth.userId),
          state: line ? 'ready' : 'not_counted',
          countedMilli: line ? line.countedMilli.toString() : null,
          countedAt: line ? line.countedAt.toISOString() : null,
          systemMilli: line ? line.systemMilli.toString() : null,
          differenceMilli: line ? line.differenceMilli.toString() : null,
          ...valued(line?.differenceMilli ?? null, line?.averageMillikobo ?? null, seesValue),
          // The posted line keeps the cost it was valued at, not the average beside it: only the cost typed.
          ...costs(count.opening && seesValue, line?.costMillikobo ?? null, null),
        };
      });
      countedCount = lines.length;
      itemCount = withItems ? names.length : await this.itemCount(tx, count.id);
    } else if (withItems || live) {
      worked = await this.work(tx, count, entries);
      if (!blind) value = valueOf(worked);
      items = withItems
        ? worked.map((each) => {
            const standing = blind ? null : each.outcome.entry;
            return {
              ...itemBase(
                nameOf.get(each.productId)!,
                entriesOf.get(each.productId) ?? [],
                auth.userId,
              ),
              state: each.outcome.state,
              countedMilli: standing ? standing.countedMilli.toString() : null,
              countedAt: standing ? standing.countedAt.toISOString() : null,
              systemMilli:
                standing && each.systemMilli !== null ? each.systemMilli.toString() : null,
              differenceMilli: standing ? each.outcome.differenceMilli!.toString() : null,
              ...(standing
                ? valued(each.outcome.differenceMilli, each.valueAtMillikobo, seesValue)
                : { valueKobo: null, costMissing: false }),
              ...costs(
                count.opening && seesValue && standing !== null,
                each.openingCostMillikobo,
                each.averageMillikobo,
              ),
            };
          })
        : [];
      itemCount = worked.length;
      countedCount = worked.filter((each) => each.counters > 0 || each.outcome.entry).length;
    } else {
      itemCount = await this.itemCount(tx, count.id);
      countedCount = new Set(entries.map((entry) => entry.productId)).size;
    }
    for (const item of items) item.barcodes = codes.get(item.productId) ?? [];
    // INV-04, INV-05 (CTO, 29 Dec): goods waiting for approval are not in stock: the counter is told how many
    // there are, so as not to count them. The count stays blind.
    if (count.status === 'open' && items.length > 0) {
      const waiting = await waitingGoods(tx, count.stationId);
      for (const item of items) item.waitingMilli = (waiting.get(item.productId) ?? 0n).toString();
    }
    items.sort((a, b) => a.productName.localeCompare(b.productName));
    let mayDecideNow = false;
    const grant = effectiveGrant(auth.assignments, APPROVE, count.stationId);
    // INV-04, INV-05: whoever may approve is warned of items counted while goods of them waited.
    const overlaps =
      withItems && grant && count.status === 'pending_approval'
        ? await stockOverlaps(tx, { stationId: count.stationId, countId: count.id })
        : [];
    if (count.status === 'pending_approval' && grant && value) {
      const withinLimit =
        grant.qualifier !== 'below_limit' ||
        withinApprovalLimit(
          value,
          await adjustmentLimitAt(tx, count.stationId, count.submittedAt ?? new Date()),
        );
      mayDecideNow =
        withinLimit &&
        (await this.mayDecide(tx, auth, count).then(
          () => true,
          () => false,
        ));
    }
    const people = await namesOf(
      tx,
      [count.startedBy, count.submittedBy, count.decidedBy].filter(
        (userId): userId is string => userId !== null,
      ),
    );
    const [station] = await tx
      .select({ name: stations.name })
      .from(stations)
      .where(eq(stations.id, count.stationId));
    const [category] = count.categoryId
      ? await tx
          .select({ name: productCategories.name })
          .from(productCategories)
          .where(eq(productCategories.id, count.categoryId))
      : [];
    return {
      id: count.id,
      stationId: count.stationId,
      stationName: station?.name ?? '',
      kind: count.kind as StockCountDetail['kind'],
      opening: count.opening,
      categoryName: category?.name ?? null,
      doubleCount: count.doubleCount,
      recountDifferences: count.recountDifferences,
      note: count.note,
      status: count.status as StockCountStatus,
      startedAt: count.startedAt.toISOString(),
      startedByName: people(count.startedBy),
      submittedAt: count.submittedAt?.toISOString() ?? null,
      submittedByName: count.submittedBy ? people(count.submittedBy) : null,
      decidedAt: count.decidedAt?.toISOString() ?? null,
      decidedByName: count.decidedBy ? people(count.decidedBy) : null,
      decisionNote: count.decisionNote,
      postedAt: count.postedAt?.toISOString() ?? null,
      itemCount,
      countedCount,
      valueKobo: seesValue && value ? value.valueKobo.toString() : null,
      costMissing: value?.costMissing ?? false,
      mayDecide: mayDecideNow,
      items,
      overlaps,
    };
  }

  private async itemCount(tx: TenantTx, countId: string): Promise<number> {
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(stockCountItems)
      .where(eq(stockCountItems.countId, countId));
    return row?.n ?? 0;
  }
}

function byProduct(entries: readonly Entry[]): Map<string, Entry[]> {
  const byItem = new Map<string, Entry[]>();
  for (const entry of entries) {
    const own = byItem.get(entry.productId);
    if (own) own.push(entry);
    else byItem.set(entry.productId, [entry]);
  }
  return byItem;
}

function asCountEntry(entry: Entry): CountEntry {
  return {
    id: entry.id,
    round: entry.round as 1 | 2,
    countedBy: entry.countedBy,
    countedMilli: entry.countedMilli,
    countedAt: entry.countedAt,
    unitCostKobo: entry.unitCostKobo,
  };
}

/** INV-06: the value of the count's differences without their signs; any item without a cost flags it. */
function valueOf(worked: Worked[]): AdjustmentValue {
  return adjustmentValue(
    worked.flatMap((item) =>
      item.outcome.state === 'ready'
        ? [
            {
              quantityMilli: item.outcome.differenceMilli!,
              averageMillikobo: item.valueAtMillikobo,
            },
          ]
        : [],
    ),
  );
}

/** One difference's value in kobo, half-up, shown with supplier.manage. */
function valued(
  differenceMilli: bigint | null,
  averageMillikobo: bigint | null,
  seesValue: boolean,
): { valueKobo: string | null; costMissing: boolean } {
  if (differenceMilli === null || differenceMilli === 0n)
    return { valueKobo: seesValue && differenceMilli === 0n ? '0' : null, costMissing: false };
  if (averageMillikobo === null) return { valueKobo: null, costMissing: true };
  const value = adjustmentValue([{ quantityMilli: differenceMilli, averageMillikobo }]).valueKobo;
  return { valueKobo: seesValue ? value.toString() : null, costMissing: false };
}

/**
 * INV-06: on an opening count, whoever may see averages (supplier.manage) sees each cost typed beside the
 * item's average, to judge it before approving (CTO, 29 Dec). Kobo per base unit, half-up.
 */
function costs(
  shown: boolean,
  typedMillikobo: bigint | null,
  averageMillikobo: bigint | null,
): { typedCostKobo: string | null; averageKobo: string | null } {
  const kobo = (millikobo: bigint | null) =>
    shown && millikobo !== null ? divideHalfUp(millikobo, 1000n).toString() : null;
  return { typedCostKobo: kobo(typedMillikobo), averageKobo: kobo(averageMillikobo) };
}

function itemBase(
  item: { id: string; name: string; unit: string },
  own: Entry[],
  userId: string,
): Pick<
  StockCountItemRow,
  'productId' | 'productName' | 'unit' | 'barcodes' | 'counters' | 'mine' | 'waitingMilli'
> {
  return {
    productId: item.id,
    productName: item.name,
    unit: item.unit,
    barcodes: [],
    waitingMilli: '0',
    counters: new Set(own.filter((one) => one.round === 1).map((one) => one.countedBy)).size,
    mine: own
      .filter((one) => one.countedBy === userId)
      .map((one) => ({
        id: one.id,
        round: one.round as 1 | 2,
        countedMilli: one.countedMilli.toString(),
        countedAt: one.countedAt.toISOString(),
        unitCostKobo: one.unitCostKobo?.toString() ?? null,
      })),
  };
}

function mayView(auth: TenantAuth, stationId: string): boolean {
  return ([COUNT, APPROVE] as const).some((permission) => {
    const where = stationsWithPermission(auth.assignments, permission);
    return where === 'all' || where.includes(stationId);
  });
}
