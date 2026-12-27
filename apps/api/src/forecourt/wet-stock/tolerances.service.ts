import { randomUUID } from 'node:crypto';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  isNull,
  products,
  stations,
  tanks,
  wetstockTolerances,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { toleranceFor, type ToleranceSetting } from '@dip-ledger/domain';
import type { ToleranceInput, ToleranceList } from '@dip-ledger/contracts';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { actorOf, tenantContext } from '../../staff/staff-access.js';

/**
 * WET-09, BR-WET-03: the variance tolerance of each fuel in the business, overridable per tank. A change is
 * a new row (the latest counts), audited. TODO(PRD-GAP) default (CTO, 26 Dec 2026): set by whoever holds
 * `company.settings.manage`. Until the business sets one, assumption A2 applies (PMS 0.5%, AGO and DPK
 * 0.3%, LPG 1.0%).
 */
@Injectable()
export class TolerancesService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  list(auth: TenantAuth): Promise<ToleranceList> {
    return this.db.withTenant(tenantContext(auth), (tx) => listOf(tx));
  }

  set(auth: TenantAuth, input: ToleranceInput): Promise<void> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [product] = await tx
        .select({ id: products.id, presetKey: products.presetKey })
        .from(products)
        .where(
          and(
            eq(products.id, input.productId),
            eq(products.kind, 'fuel'),
            isNull(products.archivedAt),
          ),
        );
      if (!product) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such fuel' });
      let stationId: string | null = null;
      if (input.tankId) {
        const [tank] = await tx
          .select({ stationId: tanks.stationId, productId: tanks.productId })
          .from(tanks)
          .where(and(eq(tanks.id, input.tankId), isNull(tanks.archivedAt)));
        if (!tank) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such tank' });
        if (tank.productId !== product.id)
          throw new BadRequestException({
            code: 'OTHER_FUEL',
            message: 'This tank holds another fuel.',
          });
        stationId = tank.stationId;
      }
      const settings = await settingsOf(tx);
      const before = toleranceFor(
        { id: input.tankId ?? '', productId: product.id, presetKey: product.presetKey },
        settings,
      );
      const id = randomUUID();
      await tx.insert(wetstockTolerances).values({
        id,
        tenantId: auth.tenantId,
        productId: product.id,
        stationId,
        tankId: input.tankId,
        toleranceBp: input.toleranceBp,
        setBy: auth.userId,
      });
      await this.audit.record(tx, actorOf(auth), {
        action: 'wetstock.tolerance.set',
        entityType: input.tankId ? 'tank' : 'product',
        entityId: input.tankId ?? product.id,
        stationId,
        before: { toleranceBp: before },
        after: { toleranceBp: input.toleranceBp, productId: product.id, settingId: id },
      });
    });
  }
}

async function settingsOf(tx: TenantTx): Promise<ToleranceSetting[]> {
  return (
    await tx
      .select({
        productId: wetstockTolerances.productId,
        tankId: wetstockTolerances.tankId,
        toleranceBp: wetstockTolerances.toleranceBp,
        setAt: wetstockTolerances.setAt,
      })
      .from(wetstockTolerances)
  ).map((row) => ({ ...row, setAt: row.setAt.toISOString() }));
}

async function listOf(tx: TenantTx): Promise<ToleranceList> {
  const settings = await settingsOf(tx);
  const fuels = await tx
    .select({ id: products.id, name: products.name, presetKey: products.presetKey })
    .from(products)
    .where(and(eq(products.kind, 'fuel'), isNull(products.archivedAt)))
    .orderBy(asc(products.name), asc(products.id));
  const ownTanks = await tx
    .select({
      id: tanks.id,
      name: tanks.name,
      stationId: tanks.stationId,
      stationName: stations.name,
      productId: tanks.productId,
      presetKey: products.presetKey,
    })
    .from(tanks)
    .innerJoin(stations, eq(stations.id, tanks.stationId))
    .innerJoin(products, eq(products.id, tanks.productId))
    .where(isNull(tanks.archivedAt))
    .orderBy(asc(stations.name), asc(tanks.name), asc(tanks.id));
  return {
    products: fuels.map((fuel) => ({
      productId: fuel.id,
      productName: fuel.name,
      // No tank id matches '', so this is the product's own tolerance.
      toleranceBp: toleranceFor(
        { id: '', productId: fuel.id, presetKey: fuel.presetKey },
        settings,
      ),
      source: settings.some((s) => s.productId === fuel.id && s.tankId === null)
        ? 'set'
        : 'default',
    })),
    tanks: ownTanks
      .filter((tank) =>
        settings.some((s) => s.tankId === tank.id && s.productId === tank.productId),
      )
      .map((tank) => ({
        tankId: tank.id,
        tankName: tank.name,
        stationId: tank.stationId,
        stationName: tank.stationName,
        productId: tank.productId,
        toleranceBp: toleranceFor(tank, settings),
      })),
  };
}
