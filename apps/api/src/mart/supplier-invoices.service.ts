import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  goodsReceiptLines,
  goodsReceipts,
  inArray,
  purchaseOrders,
  sql,
  stations,
  supplierInvoiceCharges,
  supplierInvoiceReceipts,
  supplierInvoices,
  supplierInvoiceVoids,
  supplierPaymentAllocations,
  supplierPaymentReversals,
  supplierPayments,
  suppliers,
  tenants,
  tradingDays,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  DEFAULT_TRADING_DAY_START,
  ageingBucket,
  daysOverdue,
  invoiceDueOn,
  purchaseOrderNumber,
  receiptValueKobo,
  supplierAgeing,
  supplierInvoiceKobo,
  tradingDayOf,
  type DayStart,
} from '@dip-ledger/domain';
import type {
  ReceiptToInvoice,
  SupplierAgeingRow,
  SupplierBalanceRow,
  SupplierInvoiceCharge,
  SupplierInvoiceInput,
  SupplierInvoiceRow,
  SupplierPaymentInput,
  SupplierPaymentMethod,
  SupplierPaymentRow,
  SupplierStatement,
  SupplierStatementLine,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { refuse } from '../setup/setup-access.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';

type Invoice = typeof supplierInvoices.$inferSelect;

/**
 * INV-12: is the receipt on an invoice that is not voided? A receipt on a live invoice cannot be reversed: the
 * invoice is voided first (after reversing any payment against it), then the receipt, then a right invoice
 * is recorded again (CTO review, 29 Dec 2026).
 */
export async function liveInvoiceOf(tx: TenantTx, receiptId: string): Promise<string | null> {
  const [row] = await tx
    .select({ invoiceNo: supplierInvoices.invoiceNo })
    .from(supplierInvoiceReceipts)
    .innerJoin(supplierInvoices, eq(supplierInvoices.id, supplierInvoiceReceipts.invoiceId))
    .leftJoin(supplierInvoiceVoids, eq(supplierInvoiceVoids.invoiceId, supplierInvoices.id))
    .where(
      and(
        eq(supplierInvoiceReceipts.receiptId, receiptId),
        sql`${supplierInvoiceVoids.id} IS NULL`,
      ),
    )
    .limit(1);
  return row?.invoiceNo ?? null;
}

/** A receipt is put on one live invoice at a time: its writers queue on it. */
async function lockReceipts(tx: TenantTx, receiptIds: readonly string[]): Promise<void> {
  for (const id of [...receiptIds].sort())
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`goods_receipt:${id}`}))`);
}

/** A supplier's invoices and payments change one writer at a time, so an invoice is never paid twice. */
async function lockSupplier(tx: TenantTx, supplierId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`supplier_money:${supplierId}`}))`);
}

async function today(tx: TenantTx, now: Date): Promise<string> {
  const [tenant] = await tx.select({ dayStart: tradingDays }).from(tenants);
  return tradingDayOf(now, tenant?.dayStart ?? DEFAULT_TRADING_DAY_START);
}

const ageingRow = (ageing: ReturnType<typeof supplierAgeing>): SupplierAgeingRow => ({
  not_due: ageing.not_due.toString(),
  days_1_30: ageing.days_1_30.toString(),
  days_31_60: ageing.days_31_60.toString(),
  days_61_90: ageing.days_61_90.toString(),
  over_90: ageing.over_90.toString(),
});

/** INV-12, INV-S6: supplier invoices, payments, statement and ageing, all with supplier.manage. */
@Injectable()
export class SupplierInvoicesService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  /** INV-12: the supplier's posted receipts at any station that no live invoice covers yet. */
  receiptsToInvoice(auth: TenantAuth, supplierId: string): Promise<ReceiptToInvoice[]> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await this.supplier(tx, supplierId);
      return this.uninvoiced(tx, supplierId);
    });
  }

  /**
   * INV-12: an invoice from posted receipts of the supplier, worth their value as received with its charges and
   * discounts (ADR 0017). TODO(PRD-GAP): should a delivery charge or a discount change what the goods cost, and so the
   * margin? Meanwhile (CTO, 2 Jan 2027): no, it changes only what is owed.
   */
  recordInvoice(auth: TenantAuth, supplierId: string, input: SupplierInvoiceInput) {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const supplier = await this.supplier(tx, supplierId);
      await lockSupplier(tx, supplierId);
      const [existing] = await tx
        .select()
        .from(supplierInvoices)
        .where(eq(supplierInvoices.id, input.id));
      if (existing) {
        if (existing.supplierId !== supplierId) throw new NotFoundException();
        return this.statementOf(tx, auth, supplierId, new Date());
      }
      const receiptIds = [...new Set(input.receiptIds)];
      await lockReceipts(tx, receiptIds);
      if (input.invoiceDate > (await today(tx, new Date())))
        refuse('INVOICE_DATE_AHEAD', 'The invoice date cannot be after today');
      const sameNumber = await tx
        .select({ id: supplierInvoices.id })
        .from(supplierInvoices)
        .leftJoin(supplierInvoiceVoids, eq(supplierInvoiceVoids.invoiceId, supplierInvoices.id))
        .where(
          and(
            eq(supplierInvoices.supplierId, supplierId),
            sql`lower(${supplierInvoices.invoiceNo}) = lower(${input.invoiceNo})`,
            sql`${supplierInvoiceVoids.id} IS NULL`,
          ),
        );
      if (sameNumber.length > 0)
        refuse('INVOICE_NUMBER_USED', 'This supplier already has an invoice with that number');
      const open = new Map((await this.uninvoiced(tx, supplierId)).map((row) => [row.id, row]));
      const chosen = receiptIds.map((id) => open.get(id));
      if (chosen.some((row) => !row))
        refuse(
          'RECEIPT_NOT_INVOICEABLE',
          'Each receipt must be goods in stock from this supplier, not on another invoice',
        );
      const rows = chosen as ReceiptToInvoice[];
      const charges = input.charges.map((each) => ({
        ...each,
        amountKobo: BigInt(each.amountKobo),
      }));
      const amountKobo = supplierInvoiceKobo(
        rows.map((row) => BigInt(row.valueKobo)),
        charges,
      );
      if (amountKobo === null)
        refuse('INVOICE_BELOW_ZERO', 'The discount is more than the rest of the invoice');
      if (amountKobo === 0n && charges.length === 0)
        refuse('INVOICE_NOTHING', 'These receipts are worth nothing');
      const invoice: Invoice = {
        id: input.id,
        tenantId: auth.tenantId,
        supplierId,
        invoiceNo: input.invoiceNo,
        invoiceDate: input.invoiceDate,
        dueOn: invoiceDueOn(input.invoiceDate, supplier.paymentTermsDays),
        amountKobo,
        note: input.note,
        createdBy: auth.userId,
        createdAt: new Date(),
      };
      await tx.insert(supplierInvoices).values(invoice);
      await tx.insert(supplierInvoiceReceipts).values(
        rows.map((row) => ({
          tenantId: auth.tenantId,
          invoiceId: input.id,
          stationId: row.stationId,
          receiptId: row.id,
          amountKobo: BigInt(row.valueKobo),
        })),
      );
      if (charges.length > 0)
        await tx.insert(supplierInvoiceCharges).values(
          charges.map((each, index) => ({
            tenantId: auth.tenantId,
            invoiceId: input.id,
            lineNo: index + 1,
            ...each,
          })),
        );
      await this.audit.record(tx, actorOf(auth), {
        action: 'supplier_invoice.record',
        entityType: 'supplier_invoice',
        entityId: input.id,
        before: null,
        after: {
          supplierId,
          invoiceNo: invoice.invoiceNo,
          invoiceDate: invoice.invoiceDate,
          dueOn: invoice.dueOn,
          amountKobo: amountKobo.toString(),
          receiptIds,
          ...(charges.length > 0 ? { charges: input.charges } : {}),
        },
      });
      return this.statementOf(tx, auth, supplierId, new Date());
    });
  }

  /** INV-12: a wrong invoice is voided with a reason, once its payments are reversed. */
  voidInvoice(auth: TenantAuth, invoiceId: string, reason: string) {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const invoice = await this.invoice(tx, invoiceId);
      await lockSupplier(tx, invoice.supplierId);
      const [voided] = await tx
        .select({ id: supplierInvoiceVoids.id })
        .from(supplierInvoiceVoids)
        .where(eq(supplierInvoiceVoids.invoiceId, invoiceId));
      if (voided) refuse('INVOICE_VOIDED', 'This invoice is already voided');
      if ((await this.paidOn(tx, [invoiceId])).get(invoiceId))
        refuse(
          'INVOICE_PAID',
          'Payments are set against this invoice: reverse them first, then void it',
        );
      await tx
        .insert(supplierInvoiceVoids)
        .values({ tenantId: auth.tenantId, invoiceId, reason, voidedBy: auth.userId });
      await this.audit.record(tx, actorOf(auth), {
        action: 'supplier_invoice.void',
        entityType: 'supplier_invoice',
        entityId: invoiceId,
        before: { voided: false, amountKobo: invoice.amountKobo.toString() },
        after: { voided: true },
        reason,
      });
      return this.statementOf(tx, auth, invoice.supplierId, new Date());
    });
  }

  /**
   * INV-12: money paid to the supplier, split over its live invoices, never more than each still owes.
   * Cash paid here does not touch a shift or a till (CTO default, 28 Dec 2026). TODO(PRD-GAP): paying
   * ahead of an invoice (a deposit, or more than is owed). Meanwhile: refused; every naira goes to an invoice.
   */
  recordPayment(auth: TenantAuth, supplierId: string, input: SupplierPaymentInput) {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await this.supplier(tx, supplierId);
      await lockSupplier(tx, supplierId);
      const [existing] = await tx
        .select()
        .from(supplierPayments)
        .where(eq(supplierPayments.id, input.id));
      if (existing) {
        if (existing.supplierId !== supplierId) throw new NotFoundException();
        return this.statementOf(tx, auth, supplierId, new Date());
      }
      if (input.paidOn > (await today(tx, new Date())))
        refuse('PAYMENT_DATE_AHEAD', 'The payment date cannot be after today');
      const invoiceIds = input.allocations.map((each) => each.invoiceId);
      if (new Set(invoiceIds).size !== invoiceIds.length)
        refuse('PAYMENT_INVOICE_TWICE', 'Each invoice is listed once');
      const invoices = await this.liveInvoices(tx, supplierId, invoiceIds);
      const paid = await this.paidOn(tx, invoiceIds);
      for (const each of input.allocations) {
        const invoice = invoices.get(each.invoiceId);
        if (!invoice)
          refuse('PAYMENT_INVOICE_NOT_OPEN', 'Each invoice must be this supplier’s and not voided');
        const owed = invoice.amountKobo - (paid.get(invoice.id) ?? 0n);
        if (BigInt(each.amountKobo) > owed)
          refuse(
            'PAYMENT_MORE_THAN_OWED',
            `Invoice ${invoice.invoiceNo} has less than that still to pay`,
          );
      }
      const amountKobo = input.allocations.reduce((sum, each) => sum + BigInt(each.amountKobo), 0n);
      await tx.insert(supplierPayments).values({
        id: input.id,
        tenantId: auth.tenantId,
        supplierId,
        paidOn: input.paidOn,
        method: input.method,
        amountKobo,
        reference: input.reference,
        note: input.note,
        createdBy: auth.userId,
      });
      await tx.insert(supplierPaymentAllocations).values(
        input.allocations.map((each) => ({
          tenantId: auth.tenantId,
          supplierId,
          paymentId: input.id,
          invoiceId: each.invoiceId,
          amountKobo: BigInt(each.amountKobo),
        })),
      );
      await this.audit.record(tx, actorOf(auth), {
        action: 'supplier_payment.record',
        entityType: 'supplier_payment',
        entityId: input.id,
        before: null,
        after: {
          supplierId,
          paidOn: input.paidOn,
          method: input.method,
          amountKobo: amountKobo.toString(),
          reference: input.reference,
          allocations: input.allocations,
        },
      });
      return this.statementOf(tx, auth, supplierId, new Date());
    });
  }

  /** INV-12: a wrong payment is reversed with a reason; what it paid is owed again. */
  reversePayment(auth: TenantAuth, paymentId: string, reason: string) {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [payment] = await tx
        .select()
        .from(supplierPayments)
        .where(eq(supplierPayments.id, paymentId));
      if (!payment) throw new NotFoundException();
      await lockSupplier(tx, payment.supplierId);
      const [reversed] = await tx
        .select({ id: supplierPaymentReversals.id })
        .from(supplierPaymentReversals)
        .where(eq(supplierPaymentReversals.paymentId, paymentId));
      if (reversed) refuse('PAYMENT_REVERSED', 'This payment is already reversed');
      await tx
        .insert(supplierPaymentReversals)
        .values({ tenantId: auth.tenantId, paymentId, reason, reversedBy: auth.userId });
      await this.audit.record(tx, actorOf(auth), {
        action: 'supplier_payment.reverse',
        entityType: 'supplier_payment',
        entityId: paymentId,
        before: { reversed: false, amountKobo: payment.amountKobo.toString() },
        after: { reversed: true },
        reason,
      });
      return this.statementOf(tx, auth, payment.supplierId, new Date());
    });
  }

  /** INV-12: the supplier's invoices, payments, running balance and ageing today. */
  statement(auth: TenantAuth, supplierId: string, now: Date): Promise<SupplierStatement> {
    return this.db.withTenant(tenantContext(auth), (tx) =>
      this.statementOf(tx, auth, supplierId, now),
    );
  }

  /** INV-12, INV-S6: every supplier with something on the books, with what is owed and overdue. */
  balances(auth: TenantAuth, now: Date): Promise<SupplierBalanceRow[]> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const day = await today(tx, now);
      const invoices = await this.invoiceRows(tx, null, day);
      const bySupplier = new Map<string, SupplierInvoiceRow[]>();
      for (const invoice of invoices)
        bySupplier.set(invoice.supplierId, [
          ...(bySupplier.get(invoice.supplierId) ?? []),
          invoice,
        ]);
      if (bySupplier.size === 0) return [];
      const names = await tx
        .select({ id: suppliers.id, name: suppliers.name })
        .from(suppliers)
        .where(inArray(suppliers.id, [...bySupplier.keys()]));
      return names
        .map(({ id, name }) => {
          const rows = bySupplier.get(id)!;
          const owed = rows.map((row) => ({
            dueOn: row.dueOn,
            outstandingKobo: BigInt(row.outstandingKobo),
          }));
          const ageing = supplierAgeing(owed, day);
          const open = owed.filter((row) => row.outstandingKobo > 0n);
          return {
            supplierId: id,
            supplierName: name,
            balanceKobo: open.reduce((sum, row) => sum + row.outstandingKobo, 0n).toString(),
            overdueKobo: (
              ageing.days_1_30 +
              ageing.days_31_60 +
              ageing.days_61_90 +
              ageing.over_90
            ).toString(),
            oldestDueOn: open.map((row) => row.dueOn).sort()[0] ?? null,
            ageing: ageingRow(ageing),
          };
        })
        .sort((a, b) => a.supplierName.localeCompare(b.supplierName));
    });
  }

  // -------------------------------------------------------------------------------------------------

  private async supplier(tx: TenantTx, supplierId: string) {
    const [supplier] = await tx.select().from(suppliers).where(eq(suppliers.id, supplierId));
    if (!supplier) throw new NotFoundException();
    return supplier;
  }

  private async invoice(tx: TenantTx, invoiceId: string): Promise<Invoice> {
    const [invoice] = await tx
      .select()
      .from(supplierInvoices)
      .where(eq(supplierInvoices.id, invoiceId));
    if (!invoice) throw new NotFoundException();
    return invoice;
  }

  private async liveInvoices(
    tx: TenantTx,
    supplierId: string,
    ids: readonly string[],
  ): Promise<Map<string, Invoice>> {
    const rows = await tx
      .select({ invoice: supplierInvoices })
      .from(supplierInvoices)
      .leftJoin(supplierInvoiceVoids, eq(supplierInvoiceVoids.invoiceId, supplierInvoices.id))
      .where(
        and(
          eq(supplierInvoices.supplierId, supplierId),
          inArray(supplierInvoices.id, [...ids]),
          sql`${supplierInvoiceVoids.id} IS NULL`,
        ),
      );
    return new Map(rows.map(({ invoice }) => [invoice.id, invoice]));
  }

  /** What payments not reversed have set against each invoice. */
  private async paidOn(tx: TenantTx, invoiceIds: readonly string[]): Promise<Map<string, bigint>> {
    if (invoiceIds.length === 0) return new Map();
    const rows = await tx
      .select({
        invoiceId: supplierPaymentAllocations.invoiceId,
        amountKobo: supplierPaymentAllocations.amountKobo,
      })
      .from(supplierPaymentAllocations)
      .leftJoin(
        supplierPaymentReversals,
        eq(supplierPaymentReversals.paymentId, supplierPaymentAllocations.paymentId),
      )
      .where(
        and(
          inArray(supplierPaymentAllocations.invoiceId, [...invoiceIds]),
          sql`${supplierPaymentReversals.id} IS NULL`,
        ),
      );
    const paid = new Map<string, bigint>();
    for (const row of rows)
      paid.set(row.invoiceId, (paid.get(row.invoiceId) ?? 0n) + row.amountKobo);
    return paid;
  }

  private async uninvoiced(tx: TenantTx, supplierId: string): Promise<ReceiptToInvoice[]> {
    const receipts = await tx
      .select({
        receipt: goodsReceipts,
        stationName: stations.name,
        orderNo: purchaseOrders.orderNo,
      })
      .from(goodsReceipts)
      .innerJoin(stations, eq(stations.id, goodsReceipts.stationId))
      .leftJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.orderId))
      .where(
        and(
          eq(goodsReceipts.supplierId, supplierId),
          eq(goodsReceipts.status, 'posted'),
          sql`NOT EXISTS (
            SELECT 1 FROM ${supplierInvoiceReceipts}
              JOIN ${supplierInvoices} ON ${supplierInvoices.id} = ${supplierInvoiceReceipts.invoiceId}
             WHERE ${supplierInvoiceReceipts.receiptId} = ${goodsReceipts.id}
               AND NOT EXISTS (SELECT 1 FROM ${supplierInvoiceVoids}
                                WHERE ${supplierInvoiceVoids.invoiceId} = ${supplierInvoices.id}))`,
        ),
      )
      .orderBy(asc(goodsReceipts.receivedAt));
    if (receipts.length === 0) return [];
    const lines = await tx
      .select({
        receiptId: goodsReceiptLines.receiptId,
        quantityMilli: goodsReceiptLines.quantityMilli,
        unitCostKobo: goodsReceiptLines.unitCostKobo,
      })
      .from(goodsReceiptLines)
      .where(
        inArray(
          goodsReceiptLines.receiptId,
          receipts.map(({ receipt }) => receipt.id),
        ),
      );
    const linesOf = new Map<string, typeof lines>();
    for (const line of lines)
      linesOf.set(line.receiptId, [...(linesOf.get(line.receiptId) ?? []), line]);
    return receipts.map(({ receipt, stationName, orderNo }) => ({
      id: receipt.id,
      stationId: receipt.stationId,
      stationName,
      receivedAt: receipt.receivedAt.toISOString(),
      tradingDay: receipt.tradingDay,
      supplierInvoiceNo: receipt.supplierInvoiceNo,
      orderNumber: orderNo === null ? null : purchaseOrderNumber(orderNo),
      valueKobo: receiptValueKobo(linesOf.get(receipt.id) ?? []).toString(),
    }));
  }

  /** Every invoice of the supplier (or of all, with null), oldest first, with what is paid and owed. */
  private async invoiceRows(
    tx: TenantTx,
    supplierId: string | null,
    day: string,
  ): Promise<SupplierInvoiceRow[]> {
    const rows = await tx
      .select({ invoice: supplierInvoices, voided: supplierInvoiceVoids })
      .from(supplierInvoices)
      .leftJoin(supplierInvoiceVoids, eq(supplierInvoiceVoids.invoiceId, supplierInvoices.id))
      .where(supplierId === null ? undefined : eq(supplierInvoices.supplierId, supplierId))
      .orderBy(asc(supplierInvoices.invoiceDate), asc(supplierInvoices.createdAt));
    if (rows.length === 0) return [];
    const ids = rows.map(({ invoice }) => invoice.id);
    const paid = await this.paidOn(tx, ids);
    const covered = await tx
      .select({
        invoiceId: supplierInvoiceReceipts.invoiceId,
        receiptId: supplierInvoiceReceipts.receiptId,
        amountKobo: supplierInvoiceReceipts.amountKobo,
        stationName: stations.name,
        receivedAt: goodsReceipts.receivedAt,
      })
      .from(supplierInvoiceReceipts)
      .innerJoin(goodsReceipts, eq(goodsReceipts.id, supplierInvoiceReceipts.receiptId))
      .innerJoin(stations, eq(stations.id, supplierInvoiceReceipts.stationId))
      .where(inArray(supplierInvoiceReceipts.invoiceId, ids))
      .orderBy(asc(goodsReceipts.receivedAt));
    const receiptsOf = new Map<string, SupplierInvoiceRow['receipts']>();
    for (const row of covered)
      receiptsOf.set(row.invoiceId, [
        ...(receiptsOf.get(row.invoiceId) ?? []),
        {
          id: row.receiptId,
          stationName: row.stationName,
          receivedAt: row.receivedAt.toISOString(),
          amountKobo: row.amountKobo.toString(),
        },
      ]);
    const chargesOf = new Map<string, SupplierInvoiceCharge[]>();
    for (const row of await tx
      .select()
      .from(supplierInvoiceCharges)
      .where(inArray(supplierInvoiceCharges.invoiceId, ids))
      .orderBy(asc(supplierInvoiceCharges.lineNo)))
      chargesOf.set(row.invoiceId, [
        ...(chargesOf.get(row.invoiceId) ?? []),
        {
          kind: row.kind as SupplierInvoiceCharge['kind'],
          amountKobo: row.amountKobo.toString(),
          note: row.note,
        },
      ]);
    const people = await namesOf(tx, [
      ...new Set(
        rows.flatMap(({ invoice, voided }) =>
          voided ? [invoice.createdBy, voided.voidedBy] : [invoice.createdBy],
        ),
      ),
    ]);
    return rows.map(({ invoice, voided }) => {
      const paidKobo = paid.get(invoice.id) ?? 0n;
      const outstanding = voided ? 0n : invoice.amountKobo - paidKobo;
      return {
        id: invoice.id,
        supplierId: invoice.supplierId,
        invoiceNo: invoice.invoiceNo,
        invoiceDate: invoice.invoiceDate,
        dueOn: invoice.dueOn,
        amountKobo: invoice.amountKobo.toString(),
        paidKobo: paidKobo.toString(),
        outstandingKobo: outstanding.toString(),
        daysOverdue: daysOverdue(invoice.dueOn, day),
        bucket: ageingBucket(invoice.dueOn, day),
        note: invoice.note,
        createdAt: invoice.createdAt.toISOString(),
        createdByName: people(invoice.createdBy),
        voidedAt: voided?.voidedAt.toISOString() ?? null,
        voidedByName: voided ? people(voided.voidedBy) : null,
        voidReason: voided?.reason ?? null,
        receipts: receiptsOf.get(invoice.id) ?? [],
        charges: chargesOf.get(invoice.id) ?? [],
      };
    });
  }

  private async paymentRows(tx: TenantTx, supplierId: string): Promise<SupplierPaymentRow[]> {
    const rows = await tx
      .select({ payment: supplierPayments, reversed: supplierPaymentReversals })
      .from(supplierPayments)
      .leftJoin(
        supplierPaymentReversals,
        eq(supplierPaymentReversals.paymentId, supplierPayments.id),
      )
      .where(eq(supplierPayments.supplierId, supplierId))
      .orderBy(asc(supplierPayments.paidOn), asc(supplierPayments.createdAt));
    if (rows.length === 0) return [];
    const allocations = await tx
      .select({
        paymentId: supplierPaymentAllocations.paymentId,
        invoiceId: supplierPaymentAllocations.invoiceId,
        invoiceNo: supplierInvoices.invoiceNo,
        amountKobo: supplierPaymentAllocations.amountKobo,
      })
      .from(supplierPaymentAllocations)
      .innerJoin(supplierInvoices, eq(supplierInvoices.id, supplierPaymentAllocations.invoiceId))
      .where(
        inArray(
          supplierPaymentAllocations.paymentId,
          rows.map(({ payment }) => payment.id),
        ),
      )
      .orderBy(asc(supplierInvoices.invoiceDate), asc(supplierInvoices.invoiceNo));
    const people = await namesOf(tx, [
      ...new Set(
        rows.flatMap(({ payment, reversed }) =>
          reversed ? [payment.createdBy, reversed.reversedBy] : [payment.createdBy],
        ),
      ),
    ]);
    return rows.map(({ payment, reversed }) => ({
      id: payment.id,
      supplierId: payment.supplierId,
      paidOn: payment.paidOn,
      method: payment.method as SupplierPaymentMethod,
      amountKobo: payment.amountKobo.toString(),
      reference: payment.reference,
      note: payment.note,
      createdAt: payment.createdAt.toISOString(),
      createdByName: people(payment.createdBy),
      reversedAt: reversed?.reversedAt.toISOString() ?? null,
      reversedByName: reversed ? people(reversed.reversedBy) : null,
      reverseReason: reversed?.reason ?? null,
      allocations: allocations
        .filter((each) => each.paymentId === payment.id)
        .map((each) => ({
          invoiceId: each.invoiceId,
          invoiceNo: each.invoiceNo,
          amountKobo: each.amountKobo.toString(),
        })),
    }));
  }

  private async statementOf(
    tx: TenantTx,
    _auth: TenantAuth,
    supplierId: string,
    now: Date,
  ): Promise<SupplierStatement> {
    const supplier = await this.supplier(tx, supplierId);
    const [day, dayStart] = await Promise.all([today(tx, now), this.dayStart(tx)]);
    const invoices = await this.invoiceRows(tx, supplierId, day);
    const payments = await this.paymentRows(tx, supplierId);
    const dayOf = (at: string) => tradingDayOf(new Date(at), dayStart);
    // The statement: an invoice on its date and a payment on its date; a void or a reversal on the day it
    // was made, so earlier lines stay as they were printed.
    const events: {
      on: string;
      order: string;
      line: Omit<SupplierStatementLine, 'balanceKobo'>;
    }[] = [];
    for (const invoice of invoices) {
      events.push({
        on: invoice.invoiceDate,
        order: invoice.createdAt,
        line: {
          on: invoice.invoiceDate,
          kind: 'invoice',
          reference: invoice.invoiceNo,
          debitKobo: invoice.amountKobo,
          creditKobo: '0',
        },
      });
      if (invoice.voidedAt)
        events.push({
          on: dayOf(invoice.voidedAt),
          order: invoice.voidedAt,
          line: {
            on: dayOf(invoice.voidedAt),
            kind: 'invoice_void',
            reference: invoice.invoiceNo,
            debitKobo: '0',
            creditKobo: invoice.amountKobo,
          },
        });
    }
    for (const payment of payments) {
      const reference =
        payment.reference ?? payment.allocations.map((each) => each.invoiceNo).join(', ');
      events.push({
        on: payment.paidOn,
        order: payment.createdAt,
        line: {
          on: payment.paidOn,
          kind: 'payment',
          reference,
          debitKobo: '0',
          creditKobo: payment.amountKobo,
        },
      });
      if (payment.reversedAt)
        events.push({
          on: dayOf(payment.reversedAt),
          order: payment.reversedAt,
          line: {
            on: dayOf(payment.reversedAt),
            kind: 'payment_reversal',
            reference,
            debitKobo: payment.amountKobo,
            creditKobo: '0',
          },
        });
    }
    events.sort((a, b) =>
      a.on !== b.on ? (a.on < b.on ? -1 : 1) : a.order < b.order ? -1 : a.order > b.order ? 1 : 0,
    );
    let balance = 0n;
    const lines = events.map(({ line }) => {
      balance += BigInt(line.debitKobo) - BigInt(line.creditKobo);
      return { ...line, balanceKobo: balance.toString() };
    });
    const ageing = supplierAgeing(
      invoices.map((row) => ({ dueOn: row.dueOn, outstandingKobo: BigInt(row.outstandingKobo) })),
      day,
    );
    return {
      supplierId,
      supplierName: supplier.name,
      paymentTermsDays: supplier.paymentTermsDays,
      today: day,
      balanceKobo: balance.toString(),
      ageing: ageingRow(ageing),
      invoices,
      payments,
      lines,
    };
  }

  private async dayStart(tx: TenantTx): Promise<DayStart> {
    const [tenant] = await tx.select({ dayStart: tradingDays }).from(tenants);
    return tenant?.dayStart ?? DEFAULT_TRADING_DAY_START;
  }
}
