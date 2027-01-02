import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  goodsReceiptLines,
  goodsReceipts,
  inArray,
  isNull,
  productUnits,
  products,
  purchaseOrderEmails,
  purchaseOrderLines,
  purchaseOrders,
  sql,
  stations,
  suppliers,
  tenants,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { orderLineTotalKobo, orderTotalKobo, purchaseOrderNumber } from '@dip-ledger/domain';
import type {
  PurchaseOrderInput,
  PurchaseOrderRow,
  PurchaseOrderStatus,
  StockItemOption,
} from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { isSample } from '../onboarding/sample/is-sample.js';
import type { TenantAuth } from '../common/http.js';
import { AuditService } from '../audit/audit.service.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { assertActiveStation, assertInScope, plain, refuse } from '../setup/setup-access.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { PurchaseOrderEmailQueue } from './purchase-order-email-queue.js';
import { ReportLogos } from '../reports/report-logo.js';
import { purchaseOrderPdf, type PurchaseOrderDocument } from './purchase-order-pdf.js';

type Order = typeof purchaseOrders.$inferSelect;

/** The base unit of an item, as an order line names it. */
const BASE_FACTOR = 1_000n;

/** INV-02: purchase orders. Lines never change; a wrong order is cancelled and made again. */
@Injectable()
export class PurchaseOrdersService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly emails: PurchaseOrderEmailQueue,
    private readonly limits: RateLimiter,
    private readonly logos: ReportLogos,
  ) {}

  list(
    auth: TenantAuth,
    stationId: string,
    status: PurchaseOrderStatus | undefined,
  ): Promise<PurchaseOrderRow[]> {
    assertInScope(auth, 'purchase.order.create', stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      // PLT-01: another business's station is refused, not answered with an empty list. An archived
      // station's orders are still listed.
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw new NotFoundException('No such station');
      const orders = await tx
        .select({ id: purchaseOrders.id })
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.stationId, stationId),
            status ? eq(purchaseOrders.status, status) : undefined,
          ),
        )
        .orderBy(desc(purchaseOrders.orderNo))
        .limit(500);
      return this.rows(
        tx,
        orders.map((order) => order.id),
      );
    });
  }

  /** The shop items an order can name, with their packs. Not their costs or prices. */
  items(auth: TenantAuth, stationId: string): Promise<StockItemOption[]> {
    assertInScope(auth, 'purchase.order.create', stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, stationId);
      const items = await tx
        .select({
          id: products.id,
          name: products.name,
          unit: products.unit,
          trackExpiry: products.trackExpiry,
        })
        .from(products)
        .where(and(eq(products.kind, 'mart'), isNull(products.archivedAt)))
        .orderBy(asc(sql`lower(${products.name})`));
      const packs = await tx
        .select()
        .from(productUnits)
        .where(isNull(productUnits.archivedAt))
        .orderBy(asc(productUnits.factorMilli));
      return items.map((item) => ({
        ...item,
        packs: packs
          .filter((pack) => pack.productId === item.id)
          .map((pack) => ({
            id: pack.id,
            name: pack.name,
            factorMilli: pack.factorMilli.toString(),
          })),
      }));
    });
  }

  get(auth: TenantAuth, id: string): Promise<PurchaseOrderRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const order = await this.load(tx, auth, id);
      const [row] = await this.rows(tx, [order.id]);
      return row!;
    });
  }

  create(auth: TenantAuth, input: PurchaseOrderInput): Promise<PurchaseOrderRow> {
    assertInScope(auth, 'purchase.order.create', input.stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, input.stationId);
      const [supplier] = await tx
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(and(eq(suppliers.id, input.supplierId), isNull(suppliers.archivedAt)));
      if (!supplier) throw new NotFoundException('No such supplier');
      const lines = await this.lines(tx, input.lines);

      // Numbers run 1, 2, 3… per business; two orders made at once never share one.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`purchase_order_no:${auth.tenantId}`}))`,
      );
      const [last] = await tx
        .select({ orderNo: sql<number>`coalesce(max(${purchaseOrders.orderNo}), 0)::int` })
        .from(purchaseOrders);
      const [order] = await tx
        .insert(purchaseOrders)
        .values({
          tenantId: auth.tenantId,
          stationId: input.stationId,
          supplierId: input.supplierId,
          orderNo: (last?.orderNo ?? 0) + 1,
          expectedOn: input.expectedOn,
          note: input.note,
          createdBy: auth.userId,
        })
        .returning();
      await tx.insert(purchaseOrderLines).values(
        lines.map((line, index) => ({
          tenantId: auth.tenantId,
          stationId: input.stationId,
          orderId: order!.id,
          lineNo: index + 1,
          ...line,
        })),
      );
      await this.audit.record(tx, actorOf(auth), {
        action: 'purchase_order.create',
        entityType: 'purchase_order',
        entityId: order!.id,
        stationId: input.stationId,
        after: plain({ ...order, lines }),
      });
      const [row] = await this.rows(tx, [order!.id]);
      return row!;
    });
  }

  /**
   * INV-02: a draft becomes sent. With an email the supplier gets the PDF, once, from the worker; an order
   * already sent can be emailed again.
   */
  send(auth: TenantAuth, id: string, email: string | null): Promise<PurchaseOrderRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const order = await this.load(tx, auth, id, true);
      if (order.status === 'cancelled') refuse('ORDER_CANCELLED', 'This order is cancelled');
      if (order.status !== 'draft' && !email) {
        refuse('ORDER_ALREADY_SENT', 'This order is already sent');
      }
      if (email) await this.limits.perInbox('purchaseOrder', auth.tenantId, email);
      if (order.status === 'draft') {
        const [after] = await tx
          .update(purchaseOrders)
          .set({ status: 'sent', sentAt: new Date(), sentBy: auth.userId })
          .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.status, 'draft')))
          .returning();
        await this.audit.record(tx, actorOf(auth), {
          action: 'purchase_order.send',
          entityType: 'purchase_order',
          entityId: id,
          stationId: order.stationId,
          before: { status: order.status },
          after: { status: after!.status, sentAt: after!.sentAt, email },
        });
      }
      if (email) {
        const [queued] = await tx
          .insert(purchaseOrderEmails)
          .values({
            tenantId: auth.tenantId,
            stationId: order.stationId,
            orderId: id,
            email,
            createdBy: auth.userId,
          })
          .returning({ id: purchaseOrderEmails.id });
        await this.audit.record(tx, actorOf(auth), {
          action: 'purchase_order.email',
          entityType: 'purchase_order',
          entityId: id,
          stationId: order.stationId,
          after: { email },
        });
        this.emails.add({ tenantId: auth.tenantId, purchaseOrderEmailId: queued!.id });
      }
      const [row] = await this.rows(tx, [id]);
      return row!;
    });
  }

  /** Only before anything is received: receipts (INV-03) keep the order they came against. */
  cancel(auth: TenantAuth, id: string, reason: string): Promise<PurchaseOrderRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const order = await this.load(tx, auth, id, true);
      if (order.status !== 'draft' && order.status !== 'sent') {
        refuse(
          'ORDER_NOT_CANCELLABLE',
          'Only a draft or a sent order with nothing received can be cancelled',
        );
      }
      // INV-03: goods waiting for approval (INV-04) count as received here too.
      const [received] = await tx
        .select({ id: goodsReceipts.id })
        .from(goodsReceipts)
        .where(
          and(
            eq(goodsReceipts.orderId, id),
            inArray(goodsReceipts.status, ['posted', 'pending_approval']),
          ),
        )
        .limit(1);
      if (received) {
        refuse(
          'ORDER_NOT_CANCELLABLE',
          'Goods have been received against this order, so it cannot be cancelled',
        );
      }
      await tx
        .update(purchaseOrders)
        .set({
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelledBy: auth.userId,
          cancelReason: reason,
        })
        .where(eq(purchaseOrders.id, id));
      await this.audit.record(tx, actorOf(auth), {
        action: 'purchase_order.cancel',
        entityType: 'purchase_order',
        entityId: id,
        stationId: order.stationId,
        before: { status: order.status },
        after: { status: 'cancelled', reason },
      });
      const [row] = await this.rows(tx, [id]);
      return row!;
    });
  }

  async pdf(auth: TenantAuth, id: string): Promise<{ filename: string; bytes: Buffer }> {
    const document = await this.db.withTenant(tenantContext(auth), async (tx) => {
      await this.load(tx, auth, id);
      return orderDocument(tx, id);
    });
    const logo = await this.logos.read(auth.tenantId);
    return { filename: `${document.number}.pdf`, bytes: await purchaseOrderPdf(document, logo) };
  }

  /** The order, if the caller may order at its station; otherwise it does not exist for them. */
  private async load(
    tx: TenantTx,
    auth: TenantAuth,
    id: string,
    forUpdate = false,
  ): Promise<Order> {
    const query = tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, id));
    const [order] = forUpdate ? await query.for('update') : await query;
    if (!order) throw new NotFoundException('No such order');
    assertInScope(auth, 'purchase.order.create', order.stationId);
    return order;
  }

  /** Each line's unit as it is now: its name and factor are kept on the line. */
  private async lines(tx: TenantTx, input: PurchaseOrderInput['lines']) {
    const productIds = [...new Set(input.map((line) => line.productId))];
    const items = await tx
      .select({ id: products.id, unit: products.unit, kind: products.kind })
      .from(products)
      .where(and(inArray(products.id, productIds), isNull(products.archivedAt)));
    const byId = new Map(items.map((item) => [item.id, item]));
    const unitIds = input.flatMap((line) => (line.unitId ? [line.unitId] : []));
    const units = unitIds.length
      ? await tx
          .select()
          .from(productUnits)
          .where(and(inArray(productUnits.id, unitIds), isNull(productUnits.archivedAt)))
      : [];
    const unitById = new Map(units.map((unit) => [unit.id, unit]));
    return input.map((line) => {
      const item = byId.get(line.productId);
      if (!item || item.kind !== 'mart') {
        throw new BadRequestException({
          code: 'NO_SUCH_ITEM',
          message: 'An item is not in the shop catalogue',
        });
      }
      const unit = line.unitId ? unitById.get(line.unitId) : null;
      if (line.unitId && (!unit || unit.productId !== line.productId)) {
        throw new BadRequestException({
          code: 'NO_SUCH_UNIT',
          message: 'A unit is not one of its item',
        });
      }
      return {
        productId: line.productId,
        unitId: unit?.id ?? null,
        unitName: unit?.name ?? item.unit,
        factorMilli: unit?.factorMilli ?? BASE_FACTOR,
        quantityMilli: BigInt(line.quantityMilli),
        unitCostKobo: BigInt(line.unitCostKobo),
      };
    });
  }

  private async rows(tx: TenantTx, ids: string[]): Promise<PurchaseOrderRow[]> {
    if (ids.length === 0) return [];
    const orders = await tx
      .select({
        order: purchaseOrders,
        stationName: stations.name,
        supplierName: suppliers.name,
        createdByName: users.name,
      })
      .from(purchaseOrders)
      .innerJoin(
        stations,
        and(
          eq(stations.tenantId, purchaseOrders.tenantId),
          eq(stations.id, purchaseOrders.stationId),
        ),
      )
      .innerJoin(
        suppliers,
        and(
          eq(suppliers.tenantId, purchaseOrders.tenantId),
          eq(suppliers.id, purchaseOrders.supplierId),
        ),
      )
      .leftJoin(users, eq(users.id, purchaseOrders.createdBy))
      .where(inArray(purchaseOrders.id, ids))
      .orderBy(desc(purchaseOrders.orderNo));
    const lines = await tx
      .select({ line: purchaseOrderLines, productName: products.name })
      .from(purchaseOrderLines)
      .innerJoin(products, eq(products.id, purchaseOrderLines.productId))
      .where(inArray(purchaseOrderLines.orderId, ids))
      .orderBy(asc(purchaseOrderLines.lineNo));
    // INV-03, INV-04: what came in against each line, in stock or waiting for approval.
    const received = await tx
      .select({
        orderLineId: goodsReceiptLines.orderLineId,
        status: goodsReceipts.status,
        baseMilli: sql<string>`sum(${goodsReceiptLines.baseQuantityMilli})`,
      })
      .from(goodsReceiptLines)
      .innerJoin(goodsReceipts, eq(goodsReceipts.id, goodsReceiptLines.receiptId))
      .where(
        and(
          inArray(goodsReceipts.orderId, ids),
          inArray(goodsReceipts.status, ['posted', 'pending_approval']),
        ),
      )
      .groupBy(goodsReceiptLines.orderLineId, goodsReceipts.status);
    const receivedOf = (lineId: string, status: string): string =>
      received.find((row) => row.orderLineId === lineId && row.status === status)?.baseMilli ?? '0';
    const emails = await tx
      .select()
      .from(purchaseOrderEmails)
      .where(inArray(purchaseOrderEmails.orderId, ids))
      .orderBy(desc(purchaseOrderEmails.requestedAt));
    return orders.map(({ order, stationName, supplierName, createdByName }) => {
      const own = lines.filter(({ line }) => line.orderId === order.id);
      const email = emails.find((row) => row.orderId === order.id);
      return {
        id: order.id,
        stationId: order.stationId,
        stationName,
        supplierId: order.supplierId,
        supplierName,
        number: purchaseOrderNumber(order.orderNo),
        status: order.status as PurchaseOrderStatus,
        expectedOn: order.expectedOn,
        note: order.note,
        totalKobo: orderTotalKobo(own.map(({ line }) => line)).toString(),
        createdAt: order.createdAt.toISOString(),
        createdByName,
        sentAt: order.sentAt?.toISOString() ?? null,
        cancelledAt: order.cancelledAt?.toISOString() ?? null,
        cancelReason: order.cancelReason,
        lines: own.map(({ line, productName }) => ({
          id: line.id,
          lineNo: line.lineNo,
          productId: line.productId,
          productName,
          unitId: line.unitId,
          unitName: line.unitName,
          factorMilli: line.factorMilli.toString(),
          quantityMilli: line.quantityMilli.toString(),
          unitCostKobo: line.unitCostKobo.toString(),
          lineTotalKobo: orderLineTotalKobo(line.quantityMilli, line.unitCostKobo).toString(),
          receivedBaseMilli: receivedOf(line.id, 'posted'),
          waitingBaseMilli: receivedOf(line.id, 'pending_approval'),
        })),
        email: email
          ? {
              address: email.email,
              status: email.status as 'pending' | 'sent' | 'failed',
              sentAt: email.sentAt?.toISOString() ?? null,
            }
          : null,
      };
    });
  }
}

/** The order as its PDF shows it. Used by the API and the worker's mailer. */
export async function orderDocument(tx: TenantTx, id: string): Promise<PurchaseOrderDocument> {
  const [found] = await tx
    .select({
      order: purchaseOrders,
      supplier: suppliers,
      businessName: tenants.name,
      businessAddress: tenants.address,
      businessTin: tenants.tin,
      currency: tenants.currencyDisplay,
      stationName: stations.name,
      stationAddress: stations.address,
    })
    .from(purchaseOrders)
    .innerJoin(tenants, eq(tenants.id, purchaseOrders.tenantId))
    .innerJoin(
      stations,
      and(
        eq(stations.tenantId, purchaseOrders.tenantId),
        eq(stations.id, purchaseOrders.stationId),
      ),
    )
    .innerJoin(
      suppliers,
      and(
        eq(suppliers.tenantId, purchaseOrders.tenantId),
        eq(suppliers.id, purchaseOrders.supplierId),
      ),
    )
    .where(eq(purchaseOrders.id, id));
  if (!found) throw new NotFoundException('No such order');
  const lines = await tx
    .select({ line: purchaseOrderLines, name: products.name })
    .from(purchaseOrderLines)
    .innerJoin(products, eq(products.id, purchaseOrderLines.productId))
    .where(eq(purchaseOrderLines.orderId, id))
    .orderBy(asc(purchaseOrderLines.lineNo));
  return {
    businessName: found.businessName,
    sample: await isSample(tx),
    businessAddress: found.businessAddress,
    businessTin: found.businessTin,
    stationName: found.stationName,
    stationAddress: found.stationAddress,
    number: purchaseOrderNumber(found.order.orderNo),
    dated: found.order.sentAt ?? found.order.createdAt,
    expectedOn: found.order.expectedOn,
    status: found.order.status,
    supplier: {
      name: found.supplier.name,
      contactName: found.supplier.contactName,
      phone: found.supplier.phone,
      email: found.supplier.email,
      address: found.supplier.address,
    },
    note: found.order.note,
    lines: lines.map(({ line, name }) => ({
      name,
      unitName: line.unitName,
      quantityMilli: line.quantityMilli,
      unitCostKobo: line.unitCostKobo,
      totalKobo: orderLineTotalKobo(line.quantityMilli, line.unitCostKobo),
    })),
    totalKobo: orderTotalKobo(lines.map(({ line }) => line)),
    currency: found.currency === 'code' ? 'code' : 'symbol',
  };
}
