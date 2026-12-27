import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  martSaleLines,
  products,
  promotions,
  sql,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { BASE_FACTOR_MILLI, isSellableQuantity, quantityStepMilli } from '@dip-ledger/domain';
import type { PromotionInput, PromotionRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import type { TenantAuth } from '../common/http.js';
import { AuditService } from '../audit/audit.service.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { assertActiveStation, assertInScope } from '../setup/setup-access.js';

type Promotion = typeof promotions.$inferSelect;

/**
 * POS-06: a station's promotions, set up on the web and synced to its tills. A promotion is never
 * edited or removed: it is stopped (`cancelled_at`), and a new one is made instead.
 * TODO(PRD-GAP): the PRD does not say who sets promotions up. A promotion gives goods away, so whoever
 * sets prices does (price.set: owners); whoever sees station setup may look.
 */
@Injectable()
export class MartPromotionsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  /** The station's promotions, the latest first. */
  list(auth: TenantAuth, stationId: string): Promise<PromotionRow[]> {
    assertInScope(auth, 'station.setup', stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, stationId);
      const rows = await tx
        .select()
        .from(promotions)
        .where(eq(promotions.stationId, stationId))
        .orderBy(desc(promotions.startsAt), desc(promotions.createdAt));
      return rowsOf(tx, rows);
    });
  }

  create(auth: TenantAuth, input: PromotionInput): Promise<PromotionRow> {
    assertInScope(auth, 'price.set', input.stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, input.stationId);
      const buying = input.kind === 'buy_x_get_y';
      const ids = [input.freeProductId, ...(buying && input.productId ? [input.productId] : [])];
      const items = await tx
        .select({ id: products.id, name: products.name, unit: products.unit })
        .from(products)
        .where(
          and(inArray(products.id, ids), eq(products.kind, 'mart'), isNull(products.archivedAt)),
        );
      const itemOf = new Map(items.map((item) => [item.id, item]));
      const free = itemOf.get(input.freeProductId);
      if (!free) refuseItem('The free item is not a mart item in use.');
      assertWhole(free, BigInt(input.freeQuantityMilli));
      if (buying) {
        const bought = itemOf.get(input.productId!);
        if (!bought) refuseItem('The item to buy is not a mart item in use.');
        assertWhole(bought, BigInt(input.buyQuantityMilli!));
      }
      const [row] = await tx
        .insert(promotions)
        .values({
          tenantId: auth.tenantId,
          stationId: input.stationId,
          kind: input.kind,
          name: input.name,
          productId: buying ? input.productId : null,
          buyQuantityMilli: buying ? BigInt(input.buyQuantityMilli!) : null,
          freeProductId: input.freeProductId,
          freeQuantityMilli: BigInt(input.freeQuantityMilli),
          minFuelKobo: buying ? null : BigInt(input.minFuelKobo!),
          startsAt: new Date(input.startsAt),
          endsAt: new Date(input.endsAt),
          createdBy: auth.userId,
        })
        .returning();
      const [made] = await rowsOf(tx, [row!]);
      await this.audit.record(tx, actorOf(auth), {
        action: 'mart.promotion.create',
        entityType: 'promotion',
        entityId: made!.id,
        stationId: input.stationId,
        before: null,
        after: auditOf(made!),
      });
      return made!;
    });
  }

  /** Stops a promotion now. A till that was offline may still give it until it hears. */
  stop(auth: TenantAuth, promotionId: string): Promise<PromotionRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [found] = await tx.select().from(promotions).where(eq(promotions.id, promotionId));
      if (!found) throw new NotFoundException('No such promotion');
      assertInScope(auth, 'price.set', found.stationId);
      const now = new Date();
      // Only a running or coming promotion stops; two stops at once leave the first one's time.
      const [stopped] = await tx
        .update(promotions)
        .set({ cancelledAt: now })
        .where(
          and(
            eq(promotions.id, promotionId),
            isNull(promotions.cancelledAt),
            gt(promotions.endsAt, now),
          ),
        )
        .returning();
      if (!stopped)
        throw new ConflictException({
          code: 'PROMOTION_OVER',
          message: 'This promotion has already ended.',
        });
      const [before] = await rowsOf(tx, [found]);
      const [after] = await rowsOf(tx, [stopped!]);
      await this.audit.record(tx, actorOf(auth), {
        action: 'mart.promotion.stop',
        entityType: 'promotion',
        entityId: promotionId,
        stationId: found.stationId,
        before: auditOf(before!),
        after: auditOf(after!),
      });
      return after!;
    });
  }
}

function refuseItem(message: string): never {
  throw new BadRequestException({ code: 'NOT_SELLABLE', message });
}

/** A quantity the till can sell of the item in its base unit: whole ones, or 0.1 of a litre or kg. */
function assertWhole(item: { name: string; unit: string }, quantityMilli: bigint) {
  if (!isSellableQuantity(quantityMilli, quantityStepMilli(item.unit, BASE_FACTOR_MILLI)))
    throw new BadRequestException({
      code: 'INVALID_QUANTITY',
      message: `${item.name} is not sold in that quantity.`,
    });
}

const auditOf = (row: PromotionRow) => ({
  name: row.name,
  kind: row.kind,
  productId: row.productId,
  buyQuantityMilli: row.buyQuantityMilli,
  freeProductId: row.freeProductId,
  freeQuantityMilli: row.freeQuantityMilli,
  minFuelKobo: row.minFuelKobo,
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  cancelledAt: row.cancelledAt,
});

async function rowsOf(tx: TenantTx, rows: Promotion[]): Promise<PromotionRow[]> {
  if (rows.length === 0) return [];
  const ids = [
    ...new Set(
      rows.flatMap((row) => [row.freeProductId, ...(row.productId ? [row.productId] : [])]),
    ),
  ];
  const items = await tx
    .select({ id: products.id, name: products.name, unit: products.unit })
    .from(products)
    .where(inArray(products.id, ids));
  const itemOf = new Map(items.map((item) => [item.id, item]));
  const given = await tx
    .select({ id: martSaleLines.promotionId, count: sql<number>`count(*)::int` })
    .from(martSaleLines)
    .where(
      inArray(
        martSaleLines.promotionId,
        rows.map((row) => row.id),
      ),
    )
    .groupBy(martSaleLines.promotionId);
  const givenOf = new Map(given.map((each) => [each.id, each.count]));
  return rows.map((row) => {
    const bought = row.productId ? itemOf.get(row.productId) : undefined;
    const free = itemOf.get(row.freeProductId);
    return {
      id: row.id,
      stationId: row.stationId,
      kind: row.kind as PromotionRow['kind'],
      name: row.name,
      productId: row.productId,
      productName: bought?.name ?? null,
      productBaseUnit: bought?.unit ?? null,
      buyQuantityMilli: row.buyQuantityMilli?.toString() ?? null,
      freeProductId: row.freeProductId,
      freeProductName: free?.name ?? '',
      freeBaseUnit: free?.unit ?? '',
      freeQuantityMilli: row.freeQuantityMilli.toString(),
      minFuelKobo: row.minFuelKobo?.toString() ?? null,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      givenCount: givenOf.get(row.id) ?? 0,
    };
  });
}
