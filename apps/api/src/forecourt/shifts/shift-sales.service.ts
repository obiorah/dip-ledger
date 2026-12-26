import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  asc,
  eq,
  fuelSales,
  fuelSaleVoids,
  nozzles,
  products,
  pumps,
  shifts,
  stations,
  type TenantDatabase,
} from '@dip-ledger/db';
import { effectiveGrant, shiftSalesSums } from '@dip-ledger/domain';
import type { PaymentMethod, ShiftSales, VoidReason } from '@dip-ledger/contracts';
import type { TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { tenantContext } from '../../staff/staff-access.js';
import { ShiftReportsService } from './shift-reports.service.js';
import { namesOf } from './shift-records.js';

/**
 * SHF-15: one shift's sales, for someone who can read the station's shift reports. Any other shift, and any
 * shift for a grant of stock only, is "No such shift", as the shift panel answers (RPT-14).
 */
@Injectable()
export class ShiftSalesService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly reports: ShiftReportsService,
  ) {}

  async list(
    auth: TenantAuth,
    shiftId: string,
    page: { offset: number; limit: number },
  ): Promise<ShiftSales> {
    const found = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [row] = await tx
        .select({ shift: shifts, stationName: stations.name })
        .from(shifts)
        .innerJoin(stations, eq(stations.id, shifts.stationId))
        .where(eq(shifts.id, shiftId));
      return row ?? null;
    });
    const grant =
      found && effectiveGrant(auth.assignments, 'reports.station.view', found.shift.stationId);
    if (!found || !grant || grant.qualifier === 'stock_only') {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such shift.' });
    }
    const { shift, stationName } = found;
    // A closed shift is read by its latest version, as its shift report shows it.
    const report =
      shift.status === 'open'
        ? null
        : ((await this.reports.day(auth, shift.stationId, shift.tradingDay)).shifts.find(
            (each) => each.shiftId === shift.id,
          ) ?? null);
    const bySale = shift.mode !== 'totals';
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const name = await namesOf(tx, [shift.attendantId]);
      // The sums cover the whole shift; the page is a slice of the same list.
      const all = bySale
        ? await tx
            .select({
              saleId: fuelSales.id,
              soldAt: fuelSales.soldAt,
              pump: pumps.name,
              nozzle: nozzles.name,
              productName: products.name,
              unit: products.unit,
              quantityMilli: fuelSales.quantityMilli,
              amountKobo: fuelSales.amountKobo,
              method: fuelSales.method,
              reference: fuelSales.reference,
              voidId: fuelSaleVoids.id,
              voidReason: fuelSaleVoids.reason,
              voidNote: fuelSaleVoids.note,
              voidedAt: fuelSaleVoids.voidedAt,
            })
            .from(fuelSales)
            .innerJoin(nozzles, eq(nozzles.id, fuelSales.nozzleId))
            .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
            .innerJoin(products, eq(products.id, fuelSales.productId))
            .leftJoin(fuelSaleVoids, eq(fuelSaleVoids.saleId, fuelSales.id))
            .where(eq(fuelSales.shiftId, shift.id))
            .orderBy(asc(fuelSales.soldAt), asc(fuelSales.id))
        : [];
      const sums = bySale
        ? shiftSalesSums(
            all.map((sale) => ({
              amountKobo: sale.amountKobo,
              method: sale.method,
              voided: sale.voidId !== null,
            })),
          )
        : null;
      const slice = all.slice(page.offset, page.offset + page.limit);
      const count = report?.declarations.at(-1) ?? null;
      const metersKobo = report
        ? report.nozzles.reduce((sum, nozzle) => sum + BigInt(nozzle.valueKobo), 0n).toString()
        : null;
      return {
        shift: {
          shiftId: shift.id,
          stationId: shift.stationId,
          stationName,
          tradingDay: shift.tradingDay,
          attendantName: name(shift.attendantId),
          openedAt: shift.openedAt.toISOString(),
          closedAt: report?.closedAt ?? null,
          mode: shift.mode as ShiftSales['shift']['mode'],
          status: (report?.status ?? shift.status) as ShiftSales['shift']['status'],
        },
        soFar: shift.status === 'open',
        rungUp: sums && {
          rungUpKobo: sums.rungUpKobo.toString(),
          cashKobo: sums.cashKobo.toString(),
          cardKobo: sums.cardKobo.toString(),
          transferKobo: sums.transferKobo.toString(),
          count: sums.count,
          voidedCount: sums.voidedCount,
        },
        declared:
          !bySale && count
            ? {
                cashKobo: count.declaredCashKobo,
                cardKobo: count.cardKobo,
                transferKobo: count.transferKobo,
              }
            : null,
        metersKobo,
        sales: slice.map((sale) => ({
          saleId: sale.saleId,
          soldAt: sale.soldAt.toISOString(),
          nozzle: `${sale.pump} ${sale.nozzle}`,
          productName: sale.productName,
          unit: sale.unit,
          quantityMilli: sale.quantityMilli.toString(),
          amountKobo: sale.amountKobo.toString(),
          method: sale.method as PaymentMethod,
          reference: sale.reference,
          voided:
            sale.voidId === null
              ? null
              : {
                  reason: sale.voidReason as VoidReason,
                  note: sale.voidNote,
                  at: sale.voidedAt!.toISOString(),
                },
        })),
        nextOffset: page.offset + page.limit < all.length ? page.offset + page.limit : null,
      };
    });
  }
}
