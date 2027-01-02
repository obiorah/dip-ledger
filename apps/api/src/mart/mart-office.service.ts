import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  martReturns,
  martSalePayments,
  martSales,
  martSaleVoids,
  or,
  productUnits,
  products,
  quickKeys,
  sql,
  stations,
  tenants,
  tillClosings,
  tillDecisions,
  tillSessions,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveGrant,
  standingTerminalTotals,
  stationDayCards,
  terminalTotalsSettled,
} from '@dip-ledger/domain';
import type {
  QuickKeySet,
  QuickKeysInput,
  TillCount,
  TillDecisionInput,
  TillDetail,
  TillSettings,
  TillSummary,
} from '@dip-ledger/contracts';
import { afterExpensesOf, cashExpensesOf, sessionExpensesItem } from '../expenses/expense-cash.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import type { TenantAuth } from '../common/http.js';
import { AuditService } from '../audit/audit.service.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { cardCheckOf } from '../forecourt/shifts/shift-reports.service.js';
import { changeItems, dayStartOf, isOwner } from '../forecourt/shifts/terminal-changes.js';
import { dailyFigures } from '../reports/daily-figures.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import {
  assertActiveStation,
  assertInScope,
  assertMaySetUp,
  maySetUp,
} from '../setup/setup-access.js';
import { SyncRejection } from '../sync/sync-handlers.js';
import { TillCloseService } from './till-close.service.js';
import { managesHere } from './till-records.js';
import { tillTerminalEntries } from './till-terminals.js';

type Count = typeof tillClosings.$inferSelect;
type Decision = typeof tillDecisions.$inferSelect;
type Till = typeof tillSessions.$inferSelect;

/** POS-02, POS-06, POS-11: the mart in the back office. */
@Injectable()
export class MartOfficeService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly closes: TillCloseService,
  ) {}

  /**
   * POS-02: a station's quick keys and the items that may go on one.
   * TODO(PRD-GAP): the PRD does not say who arranges quick keys; whoever may change station setup does
   * (owners; station managers look only).
   */
  quickKeys(auth: TenantAuth, stationId: string): Promise<QuickKeySet> {
    assertInScope(auth, 'station.setup', stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, stationId);
      return {
        stationId,
        keys: await keysOf(tx, stationId),
        items: await martItems(tx),
        mayEdit: maySetUp(auth, stationId),
      };
    });
  }

  /** POS-02: replaces the station's quick keys with these. Keys are layout, not records, so they may go. */
  setQuickKeys(auth: TenantAuth, input: QuickKeysInput): Promise<QuickKeySet> {
    assertInScope(auth, 'station.setup', input.stationId);
    assertMaySetUp(auth, input.stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, input.stationId);
      await assertSellable(tx, input.keys);
      // Two people saving at once: the second waits, then replaces the first's whole set.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('quick_keys'), hashtext(${input.stationId}))`,
      );
      const before = await keysOf(tx, input.stationId);
      await tx.delete(quickKeys).where(eq(quickKeys.stationId, input.stationId));
      if (input.keys.length > 0)
        await tx.insert(quickKeys).values(
          input.keys.map((key) => ({
            tenantId: auth.tenantId,
            stationId: input.stationId,
            page: key.page,
            position: key.position,
            productId: key.productId,
            unitId: key.unitId,
            createdBy: auth.userId,
          })),
        );
      const after = await keysOf(tx, input.stationId);
      await this.audit.record(tx, actorOf(auth), {
        action: 'mart.quick_keys.set',
        entityType: 'station',
        entityId: input.stationId,
        stationId: input.stationId,
        before: { keys: before.map(placed) },
        after: { keys: after.map(placed) },
      });
      return { stationId: input.stationId, keys: after, items: await martItems(tx), mayEdit: true };
    });
  }

  /** POS-01, POS-06, POS-09, BR-MRT-04: the till's settings; every member may read them, as /settings. */
  settings(auth: TenantAuth): Promise<TillSettings> {
    return this.db.withTenant(tenantContext(auth), (tx) => readSettings(tx));
  }

  updateSettings(auth: TenantAuth, input: TillSettings): Promise<TillSettings> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const before = await readSettings(tx);
      await tx
        .update(tenants)
        .set({
          tillOpeningFloatKobo: BigInt(input.tillOpeningFloatKobo),
          cashierDiscountLimitBp: input.cashierDiscountLimitBp,
          cashierReturnLimitKobo: BigInt(input.cashierReturnLimitKobo),
          tillVarianceTier1Kobo: BigInt(input.tillVarianceTier1Kobo),
          tillVarianceTier2Kobo: BigInt(input.tillVarianceTier2Kobo),
          updatedAt: new Date(),
        })
        .where(eq(tenants.id, auth.tenantId));
      const after = await readSettings(tx);
      await this.audit.record(tx, actorOf(auth), {
        action: 'settings.till',
        entityType: 'tenant',
        entityId: auth.tenantId,
        before,
        after,
      });
      return after;
    });
  }

  /** POS-11: a station's tills of the day, and any of its tills still waiting for a decision. */
  tills(auth: TenantAuth, stationId: string, tradingDay: string): Promise<TillSummary[]> {
    if (!seesCash(auth, stationId)) throw new NotFoundException('No such station');
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      // A station of another business does not exist here (RLS), so it is refused, not listed empty.
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw new NotFoundException('No such station');
      const tills = await tx
        .select()
        .from(tillSessions)
        .where(
          and(
            eq(tillSessions.stationId, stationId),
            or(
              eq(tillSessions.tradingDay, tradingDay),
              eq(tillSessions.status, 'pending_approval'),
            ),
          ),
        )
        .orderBy(asc(tillSessions.openedAt), asc(tillSessions.id));
      return summaries(tx, tills);
    });
  }

  /** POS-11: one till with its counts, its decisions and its sales. */
  till(auth: TenantAuth, tillId: string): Promise<TillDetail> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [row] = await tx
        .select({ till: tillSessions, stationName: stations.name })
        .from(tillSessions)
        .innerJoin(stations, eq(stations.id, tillSessions.stationId))
        .where(eq(tillSessions.id, tillId));
      if (!row || !seesCash(auth, row.till.stationId)) throw new NotFoundException('No such till');
      const [summary] = await summaries(tx, [row.till]);
      const counts = await countsOf(tx, [tillId]);
      const sales = await tx
        .select({
          sale: martSales,
          voided: sql<boolean>`${martSaleVoids.id} IS NOT NULL`,
          methods: sql<string[]>`coalesce((SELECT array_agg(DISTINCT ${martSalePayments.method})
            FROM ${martSalePayments} WHERE ${martSalePayments.saleId} = ${martSales.id}), '{}')`,
        })
        .from(martSales)
        .leftJoin(martSaleVoids, eq(martSaleVoids.saleId, martSales.id))
        .where(eq(martSales.tillSessionId, tillId))
        .orderBy(asc(martSales.soldAt), asc(martSales.receiptSeq));
      const [refunds] = await tx
        .select({ kobo: sql<string>`coalesce(sum(${martReturns.refundKobo}), 0)::text` })
        .from(martReturns)
        .where(eq(martReturns.tillSessionId, tillId));
      return {
        ...summary!,
        stationName: row.stationName,
        counts: counts.get(tillId) ?? [],
        saleRows: sales.map(({ sale, voided, methods }) => ({
          id: sale.id,
          receiptNo: sale.receiptNo,
          soldAt: sale.soldAt.toISOString(),
          totalKobo: sale.totalKobo.toString(),
          discountKobo: sale.discountKobo.toString(),
          vatKobo: sale.vatKobo.toString(),
          methods,
          voided,
        })),
        returnsKobo: refunds?.kobo ?? '0',
        card: await tillCard(tx, auth, row.till),
      };
    });
  }

  /**
   * POS-11, BR-SHF-08, ROLE-03, BR-APR-04: the back office decides a till's difference through the same
   * rules as a device (TillCloseService.decide), at any station where the person may.
   */
  async decide(auth: TenantAuth, tillId: string, input: TillDecisionInput): Promise<void> {
    try {
      await this.db.withTenant(tenantContext(auth), (tx) =>
        this.closes.decide(
          tx,
          randomUUID(),
          {
            till_session_id: tillId,
            closing_id: input.closingId,
            decision: input.decision,
            comment: input.comment,
          },
          auth,
          { stationId: null, deviceId: null, at: new Date(), actor: actorOf(auth) },
        ),
      );
    } catch (error) {
      if (!(error instanceof SyncRejection)) throw error;
      const body = { code: error.code, message: error.reason };
      if (error.code === 'NOT_FOUND') throw new NotFoundException(body);
      if (error.code === 'ALREADY_DECIDED') throw new ConflictException(body);
      throw new ForbiddenException(body);
    }
  }
}

/**
 * PRD-GAPS No. 112 (ADR 0038): a shop till's card sales against its terminals. Worked out from the whole day, as a
 * terminal it shared with the forecourt is checked there.
 */
async function tillCard(tx: TenantTx, auth: TenantAuth, till: Till): Promise<TillDetail['card']> {
  if (till.shiftId || till.status === 'open') return null;
  const { stationId, tradingDay } = till;
  const [day] = await dailyFigures(tx, {
    stationIds: [stationId],
    from: tradingDay,
    to: tradingDay,
  });
  const cards = stationDayCards(day!);
  const check = cards.tills[cards.countedTills.findIndex((each) => each.tillId === till.id)]!;
  const entries = (await tillTerminalEntries(tx, [till.id])).get(till.id) ?? [];
  const name = await namesOf(
    tx,
    entries.map(({ createdBy }) => createdBy),
  );
  const dayStart = await dayStartOf(tx);
  const mayEnter = managesHere(auth.assignments, 'till.close', stationId);
  return {
    ...cardCheckOf(
      standingTerminalTotals(entries).map((total) => ({
        ...total,
        changes: changeItems(entries, total.label, { tradingDay, dayStart, name }),
      })),
      check,
    ),
    mayEnter,
    mayReplace:
      mayEnter &&
      (!terminalTotalsSettled(tradingDay, dayStart, new Date()) || isOwner(auth.assignments)),
  };
}

/** A storekeeper's station reports are stock only (as SHF-13): a till's cash is not for them. */
function seesCash(auth: TenantAuth, stationId: string): boolean {
  const grant = effectiveGrant(auth.assignments, 'reports.station.view', stationId);
  return grant !== null && grant.qualifier !== 'stock_only';
}

const placed = (key: {
  page: number;
  position: number;
  productId: string;
  unitId: string | null;
}) => `${key.page}.${key.position} ${key.productId}${key.unitId ? `/${key.unitId}` : ''}`;

async function keysOf(tx: TenantTx, stationId: string) {
  const rows = await tx
    .select({
      page: quickKeys.page,
      position: quickKeys.position,
      productId: quickKeys.productId,
      unitId: quickKeys.unitId,
      name: products.name,
      unit: products.unit,
      packName: productUnits.name,
    })
    .from(quickKeys)
    .innerJoin(products, eq(products.id, quickKeys.productId))
    .leftJoin(productUnits, eq(productUnits.id, quickKeys.unitId))
    .where(eq(quickKeys.stationId, stationId))
    .orderBy(asc(quickKeys.page), asc(quickKeys.position));
  return rows.map(({ unit, packName, ...key }) => ({ ...key, unitName: packName ?? unit }));
}

/** The mart items in use, with their packs, by name. */
async function martItems(tx: TenantTx): Promise<QuickKeySet['items']> {
  const items = await tx
    .select({ id: products.id, name: products.name, unit: products.unit })
    .from(products)
    .where(and(eq(products.kind, 'mart'), isNull(products.archivedAt)))
    .orderBy(asc(products.name), asc(products.id));
  const packs = await tx
    .select({ id: productUnits.id, productId: productUnits.productId, name: productUnits.name })
    .from(productUnits)
    .innerJoin(products, eq(products.id, productUnits.productId))
    .where(
      and(eq(products.kind, 'mart'), isNull(products.archivedAt), isNull(productUnits.archivedAt)),
    )
    .orderBy(asc(productUnits.factorMilli), asc(productUnits.name));
  const byItem = new Map<string, { id: string; name: string }[]>();
  for (const pack of packs)
    byItem.set(pack.productId, [
      ...(byItem.get(pack.productId) ?? []),
      { id: pack.id, name: pack.name },
    ]);
  return items.map((item) => ({ ...item, packs: byItem.get(item.id) ?? [] }));
}

/** Every key sells a mart item in use, in its base unit or one of its packs in use. */
async function assertSellable(tx: TenantTx, keys: QuickKeysInput['keys']) {
  if (keys.length === 0) return;
  const items = await tx
    .select({ id: products.id })
    .from(products)
    .where(
      and(
        inArray(products.id, [...new Set(keys.map((key) => key.productId))]),
        eq(products.kind, 'mart'),
        isNull(products.archivedAt),
      ),
    );
  const known = new Set(items.map((item) => item.id));
  const unitIds = keys.flatMap((key) => (key.unitId ? [key.unitId] : []));
  const units =
    unitIds.length === 0
      ? []
      : await tx
          .select({ id: productUnits.id, productId: productUnits.productId })
          .from(productUnits)
          .where(and(inArray(productUnits.id, unitIds), isNull(productUnits.archivedAt)));
  const unitOf = new Map(units.map((unit) => [unit.id, unit.productId]));
  for (const key of keys) {
    if (!known.has(key.productId))
      throw new BadRequestException({
        code: 'NOT_SELLABLE',
        message: 'A key is for an item that is not a mart item in use.',
      });
    if (key.unitId && unitOf.get(key.unitId) !== key.productId)
      throw new BadRequestException({
        code: 'NOT_SELLABLE',
        message: 'A key is for a pack that is not one of its item’s packs in use.',
      });
  }
}

async function readSettings(tx: TenantTx): Promise<TillSettings> {
  const [tenant] = await tx
    .select({
      tillOpeningFloatKobo: tenants.tillOpeningFloatKobo,
      cashierDiscountLimitBp: tenants.cashierDiscountLimitBp,
      cashierReturnLimitKobo: tenants.cashierReturnLimitKobo,
      tillVarianceTier1Kobo: tenants.tillVarianceTier1Kobo,
      tillVarianceTier2Kobo: tenants.tillVarianceTier2Kobo,
    })
    .from(tenants);
  if (!tenant) throw new Error('The active tenant is not visible');
  return {
    tillOpeningFloatKobo: tenant.tillOpeningFloatKobo.toString(),
    cashierDiscountLimitBp: tenant.cashierDiscountLimitBp,
    cashierReturnLimitKobo: tenant.cashierReturnLimitKobo.toString(),
    tillVarianceTier1Kobo: tenant.tillVarianceTier1Kobo.toString(),
    tillVarianceTier2Kobo: tenant.tillVarianceTier2Kobo.toString(),
  };
}

/** Each till with how many sales stand, what they took, and its last count. */
async function summaries(tx: TenantTx, tills: Till[]): Promise<TillSummary[]> {
  if (tills.length === 0) return [];
  const ids = tills.map((till) => till.id);
  const sold = await tx
    .select({
      tillId: martSales.tillSessionId,
      sales: sql<number>`count(*)::int`,
      kobo: sql<string>`sum(${martSales.totalKobo})::text`,
    })
    .from(martSales)
    .leftJoin(martSaleVoids, eq(martSaleVoids.saleId, martSales.id))
    .where(and(inArray(martSales.tillSessionId, ids), isNull(martSaleVoids.id)))
    .groupBy(martSales.tillSessionId);
  const soldBy = new Map(sold.map((row) => [row.tillId, row]));
  const counts = await countsOf(tx, ids);
  // EXP1-03, EXP1-04 (P1.6): a mart till's cash expenses; a forecourt till's belong to its shift.
  const spent = await cashExpensesOf(tx, { tillIds: ids });
  const spentItems = new Map(
    await Promise.all(
      ids.map(async (id) => [id, await sessionExpensesItem(tx, spent.get(id))] as const),
    ),
  );
  return tills.map((till) => ({
    id: till.id,
    stationId: till.stationId,
    cashierId: till.cashierId,
    cashierName: till.cashierName,
    status: till.status as TillSummary['status'],
    openedAt: till.openedAt.toISOString(),
    tradingDay: till.tradingDay,
    openingFloatKobo: till.openingFloatKobo.toString(),
    sales: soldBy.get(till.id)?.sales ?? 0,
    salesKobo: soldBy.get(till.id)?.kobo ?? '0',
    count: counts.get(till.id)?.at(-1) ?? null,
    shiftId: till.shiftId,
    expenses: spentItems.get(till.id)!,
  }));
}

/** Every count of these tills, first to last, each with its decision. */
async function countsOf(tx: TenantTx, tillIds: string[]): Promise<Map<string, TillCount[]>> {
  const rows = await tx
    .select({ count: tillClosings, decision: tillDecisions })
    .from(tillClosings)
    .leftJoin(tillDecisions, eq(tillDecisions.closingId, tillClosings.id))
    .where(inArray(tillClosings.tillSessionId, tillIds))
    .orderBy(asc(tillClosings.tillSessionId), asc(tillClosings.attempt));
  const name = await namesOf(
    tx,
    rows.map(({ count }) => count.createdBy),
  );
  const after = await afterExpensesOf(tx, { tillClosingIds: rows.map(({ count }) => count.id) });
  const byTill = new Map<string, TillCount[]>();
  for (const { count, decision } of rows)
    byTill.set(count.tillSessionId, [
      ...(byTill.get(count.tillSessionId) ?? []),
      { ...countItem(count, decision, name), afterExpenses: after.get(count.id) ?? null },
    ]);
  return byTill;
}

function countItem(
  count: Count,
  decision: Decision | null,
  name: (userId: string) => string | null,
): TillCount {
  return {
    id: count.id,
    attempt: count.attempt,
    cashSalesKobo: count.cashSalesKobo.toString(),
    cashRefundsKobo: count.cashRefundsKobo.toString(),
    openingFloatKobo: count.openingFloatKobo.toString(),
    cardKobo: count.cardKobo.toString(),
    transferKobo: count.transferKobo.toString(),
    pettyCashKobo: count.pettyCashKobo.toString(),
    expectedCashKobo: count.expectedCashKobo.toString(),
    declaredCashKobo: count.declaredCashKobo.toString(),
    varianceKobo: count.varianceKobo.toString(),
    band: count.band,
    closedAt: count.closedAt.toISOString(),
    countedBy: name(count.createdBy),
    decision: decision
      ? {
          decision: decision.decision as 'accept' | 'recount',
          comment: decision.comment,
          by: decision.decidedByName,
          at: decision.decidedAt.toISOString(),
        }
      : null,
  };
}
