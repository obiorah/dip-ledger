import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  inArray,
  martReturnLines,
  martSaleLines,
  martSalePayments,
  martSales,
  martSaleVoids,
  products,
  sql,
  type TenantDatabase,
} from '@dip-ledger/db';
import { effectiveGrant } from '@dip-ledger/domain';
import type { ReceiptForReturnAnswer } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import type { TenantAuth } from '../common/http.js';
import { tenantContext } from '../staff/staff-access.js';

/**
 * POS-09: a receipt the phone no longer holds, read live for a return. Nothing is written; the return
 * itself still goes through /sync/upload and its checks (TillReturnsService).
 * TODO(PRD-GAP): may a receipt of another station of the business come back here? Until the PRD says,
 * only this station's; another station's is not found.
 */
@Injectable()
export class TillReceiptsService {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  async receipt(
    auth: TenantAuth,
    stationId: string,
    receiptNo: string,
  ): Promise<ReceiptForReturnAnswer> {
    const missing = () => new NotFoundException({ code: 'NOT_FOUND', message: 'No such receipt' });
    if (!effectiveGrant(auth.assignments, 'mart.return', stationId)) throw missing();
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [sale] = await tx
        .select()
        .from(martSales)
        .where(
          and(
            eq(martSales.stationId, stationId),
            eq(sql`upper(${martSales.receiptNo})`, receiptNo.trim().toUpperCase()),
          ),
        );
      if (!sale) throw missing();
      const lines = await tx
        .select({
          id: martSaleLines.id,
          productId: martSaleLines.productId,
          name: products.name,
          unitName: martSaleLines.unitName,
          factorMilli: martSaleLines.factorMilli,
          quantityMilli: martSaleLines.quantityMilli,
          netKobo: martSaleLines.netKobo,
          vatKobo: martSaleLines.vatKobo,
          promotionId: martSaleLines.promotionId,
          fuelSaleId: martSaleLines.fuelSaleId,
        })
        .from(martSaleLines)
        .innerJoin(products, eq(products.id, martSaleLines.productId))
        .where(eq(martSaleLines.saleId, sale.id))
        .orderBy(asc(martSaleLines.lineNo));
      const back =
        lines.length === 0
          ? []
          : await tx
              .select({
                saleLineId: martReturnLines.saleLineId,
                quantity: sql<string>`sum(${martReturnLines.quantityMilli})`,
              })
              .from(martReturnLines)
              .where(
                inArray(
                  martReturnLines.saleLineId,
                  lines.map((line) => line.id),
                ),
              )
              .groupBy(martReturnLines.saleLineId);
      const returned = new Map(back.map((row) => [row.saleLineId, String(row.quantity ?? '0')]));
      const [voided] = await tx
        .select({ id: martSaleVoids.id })
        .from(martSaleVoids)
        .where(eq(martSaleVoids.saleId, sale.id));
      const methods = await tx
        .selectDistinct({ method: martSalePayments.method })
        .from(martSalePayments)
        .where(eq(martSalePayments.saleId, sale.id));
      return {
        saleId: sale.id,
        receiptNo: sale.receiptNo,
        totalKobo: sale.totalKobo.toString(),
        soldAt: sale.soldAt.toISOString(),
        voided: voided !== undefined,
        lines: lines.map(({ fuelSaleId, ...line }) => ({
          ...line,
          withFuel: fuelSaleId !== null,
          factorMilli: line.factorMilli.toString(),
          quantityMilli: line.quantityMilli.toString(),
          netKobo: line.netKobo.toString(),
          vatKobo: line.vatKobo.toString(),
          returnedMilli: returned.get(line.id) ?? '0',
        })),
        methods: methods.map((row) => row.method),
      };
    });
  }
}
