import {
  BadRequestException,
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
  or,
  prices,
  products,
  productUnits,
  stations,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  csvCell,
  effectiveGrant,
  formatNaira,
  priceInForce,
  replacedPrice,
  stationsWithPermission,
  type PriceRecord,
} from '@dip-ledger/domain';
import type {
  priceHistoryQuery,
  pricesQuery,
  returnToCompanyPriceInput,
  setPriceInput,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { assertFeature, assertInScope, plain, refuse, withClearConflicts } from './setup-access.js';

type Out<S extends { _output: unknown }> = S['_output'];
type PriceRow = typeof prices.$inferSelect;

const TIE = {
  prices_scope_effective_at_key:
    'A price for this product already starts at that time there. Choose another time.',
};

/** SET-10 to SET-13, BR-PRC-01, BR-PRC-02: setting prices, and their history. */
@Injectable()
export class PricesService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
  ) {}

  /** Prices in force and still to come: of every fuel product, or of one product. */
  async current(auth: TenantAuth, query: Out<typeof pricesQuery>) {
    const now = new Date();
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const listed = await tx
        .select()
        .from(products)
        .where(
          query.productId
            ? eq(products.id, query.productId)
            : and(eq(products.kind, 'fuel'), isNull(products.archivedAt)),
        )
        .orderBy(asc(products.createdAt), asc(products.name));
      if (query.productId && listed.length === 0) throw new NotFoundException('No such product');
      const ids = listed.map((product) => product.id);
      const units = ids.length
        ? await tx
            .select()
            .from(productUnits)
            .where(and(inArray(productUnits.productId, ids), isNull(productUnits.archivedAt)))
            .orderBy(asc(productUnits.factorMilli))
        : [];
      const seen = ids.length
        ? await tx
            .select()
            .from(prices)
            .where(
              and(inArray(prices.productId, ids), isNull(prices.cancelledAt), priceScope(auth)),
            )
            .orderBy(asc(prices.effectiveAt))
        : [];
      const where = stationsWithPermission(auth.assignments, 'station.setup');
      const stationRows = await tx
        .select({ id: stations.id, name: stations.name })
        .from(stations)
        .where(
          and(
            isNull(stations.archivedAt),
            where === 'all' ? undefined : inArray(stations.id, where),
          ),
        )
        .orderBy(asc(stations.name));
      return plain({
        now,
        maySet: effectiveGrant(auth.assignments, 'price.set', null) !== null,
        stations: stationRows.map((station) => ({
          ...station,
          mayReturnToCompanyPrice:
            effectiveGrant(auth.assignments, 'price.station.end', station.id) !== null,
        })),
        products: listed.map((product) => ({
          id: product.id,
          name: product.name,
          unit: product.unit,
          packs: units
            .filter((unit) => unit.productId === product.id)
            .map(({ id, name }) => ({ id, name })),
        })),
        prices: stillMatters(seen, now).map((price) => ({
          id: price.id,
          productId: price.productId,
          unitId: price.unitId,
          stationId: price.stationId,
          priceKobo: price.priceKobo,
          effectiveAt: price.effectiveAt,
          endsAt: price.endsAt,
        })),
      });
    });
  }

  /** SET-10, SET-11, SET-13: adds a price for the company, or the same one at each chosen station. */
  set(auth: TenantAuth, input: Out<typeof setPriceInput>) {
    const now = new Date();
    const effectiveAt = input.effectiveAt ? new Date(input.effectiveAt) : now;
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    if (effectiveAt < now)
      throw new BadRequestException({
        code: 'PRICE_IN_THE_PAST',
        message: 'A price can start now or later, not in the past.',
      });
    if (endsAt && endsAt <= effectiveAt)
      throw new BadRequestException({
        code: 'ENDS_BEFORE_IT_STARTS',
        message: 'The end time must be after the start time.',
      });
    return this.change(auth, async (tx) => {
      const product = await this.pricedProduct(tx, input.productId, input.unitId);
      if (product.archivedAt)
        refuse('PRODUCT_INACTIVE', 'This product is not active. Activate it first.');
      const names = new Map<string, string>();
      if (input.stationIds) {
        const found = await tx
          .select({ id: stations.id, name: stations.name })
          .from(stations)
          .where(and(inArray(stations.id, input.stationIds), isNull(stations.archivedAt)));
        if (found.length !== input.stationIds.length)
          throw new NotFoundException('No such station');
        for (const station of found) names.set(station.id, station.name);
      }
      const scopes = input.stationIds ?? [null];
      // CTO decision, 19 Dec 2026: a second price for the same product, scope and time is refused.
      const ties = await tx
        .select({ stationId: prices.stationId })
        .from(prices)
        .where(
          and(
            eq(prices.productId, input.productId),
            input.unitId ? eq(prices.unitId, input.unitId) : isNull(prices.unitId),
            input.stationIds
              ? inArray(prices.stationId, input.stationIds)
              : isNull(prices.stationId),
            eq(prices.effectiveAt, effectiveAt),
            isNull(prices.cancelledAt),
          ),
        );
      if (ties.length > 0) {
        const places = ties.map((tie) =>
          tie.stationId ? names.get(tie.stationId) : 'the company',
        );
        refuse(
          'PRICE_TIE',
          `${product.name} already has a price for ${places.join(', ')} starting at that time. Choose another time.`,
        );
      }
      const before = await this.pricesOf(tx, input.productId);
      const added = await tx
        .insert(prices)
        .values(
          scopes.map((stationId) => ({
            tenantId: auth.tenantId,
            productId: input.productId,
            unitId: input.unitId,
            stationId,
            priceKobo: input.priceKobo,
            effectiveAt,
            endsAt,
            endedBy: endsAt ? auth.userId : null,
            setBy: auth.userId,
            setAt: now,
          })),
        )
        .returning();
      for (const price of added)
        await this.audit.record(tx, actorOf(auth), {
          action: 'price.set',
          entityType: 'product',
          entityId: input.productId,
          stationId: price.stationId,
          before: plain({ priceKobo: replacedPrice(before, price)?.priceKobo ?? null }),
          after: plain({
            priceId: price.id,
            unitId: price.unitId,
            priceKobo: price.priceKobo,
            effectiveAt,
            endsAt,
          }),
        });
      return { ids: added.map((price) => price.id) };
    });
  }

  /**
   * SET-10 (CTO decision, 19 Dec 2026): a scheduled price can be cancelled before it starts. Correcting
   * one is cancelling it and setting another. Someone who sets prices cancels any; a station manager
   * cancels one scheduled price of their own station under price.station.end, never a company price
   * (ADR 0007, item 11). Both are audited the same way.
   */
  cancel(auth: TenantAuth, id: string) {
    return this.change(auth, async (tx) => {
      const [price] = await tx.select().from(prices).where(eq(prices.id, id)).for('update');
      if (!price) throw new NotFoundException('No such price');
      if (!mayCancel(auth, price.stationId))
        throw new ForbiddenException({
          code: 'PERMISSION_DENIED',
          message: price.stationId
            ? 'You can cancel the scheduled prices of your own stations only'
            : 'Only someone who sets prices can cancel a company price',
        });
      await this.pricedProduct(tx, price.productId, price.unitId);
      if (price.cancelledAt) refuse('PRICE_CANCELLED', 'This price is already cancelled.');
      const now = new Date();
      if (price.effectiveAt <= now)
        refuse('PRICE_STARTED', 'This price has already started, so it can’t be cancelled.');
      await this.cancelScheduled(tx, auth, [price], now);
    });
  }

  /**
   * SET-10 (CTO decisions, 19 Dec 2026): ends the station's own price now and cancels its scheduled ones,
   * so the company price applies and stays. The person confirms a list of the scheduled prices first; if
   * it no longer matches, nothing changes and they look again.
   */
  returnToCompanyPrice(auth: TenantAuth, input: Out<typeof returnToCompanyPriceInput>) {
    assertInScope(auth, 'price.station.end', input.stationId);
    return this.change(auth, async (tx) => {
      await this.pricedProduct(tx, input.productId, input.unitId);
      const now = new Date();
      const all = await this.pricesOf(tx, input.productId, true);
      const current = priceInForce(all, input.productId, input.stationId, now, input.unitId);
      const own = current?.stationId ? current : null;
      const scheduled = all.filter(
        (price) =>
          price.stationId === input.stationId &&
          price.unitId === input.unitId &&
          price.effectiveAt > now,
      );
      if (!own && scheduled.length === 0)
        refuse('NO_STATION_PRICE', 'This station is already on the company price.');
      const company = priceInForce(all, input.productId, null, now, input.unitId);
      if (!company)
        refuse('NO_COMPANY_PRICE', 'There is no company price to return to. Set one first.');
      const agreed = new Set(input.scheduledIds);
      if (agreed.size !== scheduled.length || scheduled.some((price) => !agreed.has(price.id)))
        refuse(
          'SCHEDULED_PRICES_CHANGED',
          'The station’s scheduled prices are not the ones you confirmed. Check the list and try again.',
        );
      if (own) {
        await tx
          .update(prices)
          .set({ endsAt: now, endedBy: auth.userId })
          .where(eq(prices.id, own.id));
        await this.audit.record(tx, actorOf(auth), {
          action: 'price.return_to_company',
          entityType: 'product',
          entityId: input.productId,
          stationId: input.stationId,
          before: plain({ priceId: own.id, priceKobo: own.priceKobo, endsAt: own.endsAt }),
          after: plain({ priceId: company.id, priceKobo: company.priceKobo, endsAt: now }),
        });
      }
      await this.cancelScheduled(tx, auth, scheduled, now);
      return plain({ priceKobo: company.priceKobo });
    });
  }

  /** SET-12: newest first. A station manager sees the company's prices and their own stations'. */
  async history(auth: TenantAuth, query: Out<typeof priceHistoryQuery>) {
    if (query.stationId) assertInScope(auth, 'station.setup', query.stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const listed = await tx
        .select({ id: products.id, name: products.name, unit: products.unit })
        .from(products)
        .where(
          and(
            query.productId ? eq(products.id, query.productId) : undefined,
            query.kind ? eq(products.kind, query.kind) : undefined,
          ),
        );
      const product = new Map(listed.map((row) => [row.id, row]));
      const rows = (
        await tx
          .select()
          .from(prices)
          .where(
            and(
              query.productId ? eq(prices.productId, query.productId) : undefined,
              priceScope(auth),
            ),
          )
      ).filter((price) => product.has(price.productId));
      // The old price is worked out among the prices of the same product only.
      const byProduct = new Map<string, PriceRow[]>();
      for (const price of rows.filter((one) => !one.cancelledAt)) {
        const group = byProduct.get(price.productId);
        if (group) group.push(price);
        else byProduct.set(price.productId, [price]);
      }
      const matching = rows
        .filter((price) => !query.stationId || price.stationId === query.stationId)
        .sort(
          (a, b) =>
            b.effectiveAt.getTime() - a.effectiveAt.getTime() ||
            b.setAt.getTime() - a.setAt.getTime() ||
            a.id.localeCompare(b.id),
        );
      const shown =
        query.format === 'csv'
          ? matching
          : matching.slice(query.offset, query.offset + query.limit);
      const stationNames = new Map(
        (await tx.select({ id: stations.id, name: stations.name }).from(stations)).map((row) => [
          row.id,
          row.name,
        ]),
      );
      const unitNames = new Map(
        (await tx.select({ id: productUnits.id, name: productUnits.name }).from(productUnits)).map(
          (row) => [row.id, row.name],
        ),
      );
      const people = [
        ...new Set(
          shown
            .flatMap((price) => [price.setBy, price.endedBy, price.cancelledBy])
            .filter((id) => id !== null),
        ),
      ];
      const userNames = new Map(
        (people.length
          ? await tx
              .select({ id: users.id, name: users.name })
              .from(users)
              .where(inArray(users.id, people))
          : []
        ).map((row) => [row.id, row.name]),
      );
      return {
        total: matching.length,
        changes: shown.map((price) => ({
          id: price.id,
          product: product.get(price.productId)!.name,
          unit: price.unitId
            ? (unitNames.get(price.unitId) ?? '')
            : product.get(price.productId)!.unit,
          /** null = the company price. */
          station: price.stationId ? (stationNames.get(price.stationId) ?? '') : null,
          oldPriceKobo:
            replacedPrice(byProduct.get(price.productId) ?? [], price)?.priceKobo.toString() ??
            null,
          priceKobo: price.priceKobo.toString(),
          effectiveAt: price.effectiveAt.toISOString(),
          setBy: userNames.get(price.setBy) ?? '',
          setAt: price.setAt.toISOString(),
          endsAt: price.endsAt?.toISOString() ?? null,
          endedBy: price.endedBy ? (userNames.get(price.endedBy) ?? '') : null,
          cancelledAt: price.cancelledAt?.toISOString() ?? null,
          cancelledBy: price.cancelledBy ? (userNames.get(price.cancelledBy) ?? '') : null,
        })),
      };
    });
  }

  /** The product with the feature its kind belongs to (BIL-08), and the pack when one is named. */
  private async pricedProduct(tx: TenantTx, productId: string, unitId: string | null) {
    const [product] = await tx.select().from(products).where(eq(products.id, productId));
    if (!product) throw new NotFoundException('No such product');
    await assertFeature(
      tx,
      this.entitlements,
      product.kind === 'fuel' ? 'forecourt.shifts' : 'mart.pos',
    );
    if (unitId) {
      const [unit] = await tx
        .select({ id: productUnits.id })
        .from(productUnits)
        .where(and(eq(productUnits.id, unitId), eq(productUnits.productId, productId)));
      if (!unit) throw new NotFoundException('No such pack');
    }
    return product;
  }

  private async cancelScheduled(tx: TenantTx, auth: TenantAuth, rows: PriceRow[], now: Date) {
    for (const price of rows) {
      await tx
        .update(prices)
        .set({ cancelledAt: now, cancelledBy: auth.userId })
        .where(eq(prices.id, price.id));
      await this.audit.record(tx, actorOf(auth), {
        action: 'price.cancel',
        entityType: 'product',
        entityId: price.productId,
        stationId: price.stationId,
        before: plain({
          priceId: price.id,
          unitId: price.unitId,
          priceKobo: price.priceKobo,
          effectiveAt: price.effectiveAt,
          endsAt: price.endsAt,
        }),
        after: plain({ priceId: price.id, cancelledAt: now }),
      });
    }
  }

  /** A product's prices, without the cancelled ones. */
  private pricesOf(tx: TenantTx, productId: string, lock = false): Promise<PriceRow[]> {
    const query = tx
      .select()
      .from(prices)
      .where(and(eq(prices.productId, productId), isNull(prices.cancelledAt)));
    return lock ? query.for('update') : query;
  }

  private change<T>(auth: TenantAuth, run: (tx: TenantTx) => Promise<T>): Promise<T> {
    return withClearConflicts(TIE, () => this.db.withTenant(tenantContext(auth), run));
  }
}

/** The prices the caller may see: the company's, and those of the stations they may look at. */
function priceScope(auth: TenantAuth) {
  const where = stationsWithPermission(auth.assignments, 'station.setup');
  if (where === 'all') return undefined;
  return or(isNull(prices.stationId), inArray(prices.stationId, where));
}

/** Leaves out prices that a later one at the same scope has already replaced, and ended ones. */
function stillMatters<P extends PriceRecord & { stationId: string | null }>(rows: P[], now: Date) {
  return rows.filter((price) => {
    if (price.effectiveAt > now) return true;
    const sameScope = rows.filter((other) => other.stationId === price.stationId);
    return (
      priceInForce(sameScope, price.productId, price.stationId, now, price.unitId ?? null) === price
    );
  });
}

export type PriceChange = Awaited<ReturnType<PricesService['history']>>['changes'][number];

export function historyCsv(changes: PriceChange[]): string {
  const time = (iso: string | null) => (iso ? lagosTime(new Date(iso)) : '');
  const lines = [
    [
      'Product',
      'Unit',
      'Station',
      'Old price (naira)',
      'New price (naira)',
      'Effective (Lagos time)',
      'Set by',
      'Set at (Lagos time)',
      'Ends (Lagos time)',
      'End set by',
      'Cancelled (Lagos time)',
      'Cancelled by',
    ],
    ...changes.map((change) => [
      change.product,
      change.unit,
      change.station ?? 'Company',
      change.oldPriceKobo ? formatNaira(BigInt(change.oldPriceKobo)) : '',
      formatNaira(BigInt(change.priceKobo)),
      time(change.effectiveAt),
      change.setBy,
      time(change.setAt),
      time(change.endsAt),
      change.endedBy ?? '',
      time(change.cancelledAt),
      change.cancelledBy ?? '',
    ]),
  ];
  // The mark at the start makes Excel read it as UTF-8.
  return `\uFEFF${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** "2026-12-19 14:05" in Africa/Lagos, which sorts as text. */
function lagosTime(at: Date): string {
  return at.toLocaleString('sv-SE', {
    timeZone: 'Africa/Lagos',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

/** SET-10 (ADR 0007, item 11): who may cancel a scheduled price of this scope. */
function mayCancel(auth: TenantAuth, stationId: string | null): boolean {
  if (effectiveGrant(auth.assignments, 'price.set', stationId) !== null) return true;
  return (
    stationId !== null && effectiveGrant(auth.assignments, 'price.station.end', stationId) !== null
  );
}
