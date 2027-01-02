import { Injectable, type OnModuleInit } from '@nestjs/common';
import { eq, products, stockDrumOpenings, type TenantTx } from '@dip-ledger/db';
import { openedLitresMilli, type Permission } from '@dip-ledger/domain';
import { stockDrumOpeningUpload, type SyncUploadEntry } from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { newRecord, tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { assertActiveStation, plain } from '../setup/setup-access.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../sync/sync-handlers.js';
import { postStock } from './stock-ledger.js';
import { positionOf, positionsAt } from './stock-positions.js';

/** TODO(PRD-GAP): BR-MRT-03 does not say who may open a drum. Meanwhile whoever may count stock (CTO, 2 Jan 2027). */
const OPEN: Permission = 'stock.count';
const TOLD: Permission = 'stock.adjustment.approve';

/**
 * BR-MRT-03, ADR 0037: whole drums opened at a station, on the phone and offline. At the moment they were opened the
 * drum item goes down and the item it is sold loose as goes up by its litres, worth the same to the kobo. It is never
 * refused for want of stock, as the drum is open already; when the books then have fewer than none, the managers hear.
 */
@Injectable()
export class StockDrumsService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.handlers.register('stock_drum_openings', {
      permission: OPEN,
      entitlement: 'mart.pos',
      apply: (tx, entry, context) => this.open(tx, entry, context),
    });
  }

  private async open(tx: TenantTx, entry: SyncUploadEntry, context: SyncContext): Promise<void> {
    const upload = newRecord(entry, stockDrumOpeningUpload);
    const [existing] = await tx
      .select({ id: stockDrumOpenings.id })
      .from(stockDrumOpenings)
      .where(eq(stockDrumOpenings.id, entry.id));
    if (existing) return;
    const { stationId, tenantId, deviceAt: openedAt } = context;
    await assertActiveStation(tx, stationId);
    const [drum] = await tx.select().from(products).where(eq(products.id, upload.product_id));
    if (!drum || drum.kind !== 'mart')
      throw new SyncRejection('NOT_FOUND', 'The item is not in the mart catalogue.');
    // The litres in a drum are the item's own (BR-MRT-02). A phone that showed others is refused, never guessed at.
    if (
      !drum.opensIntoId ||
      !drum.opensIntoMilli ||
      drum.opensIntoId !== upload.into_product_id ||
      drum.opensIntoMilli !== BigInt(upload.litres_each_milli)
    )
      throw new SyncRejection(
        'DRUM_SETUP_CHANGED',
        `What ${drum.name} is opened into was changed since. Open it again on an updated phone, or count both items.`,
      );
    const drumsMilli = BigInt(upload.drums_milli);
    const litresMilli = openedLitresMilli(drumsMilli, drum.opensIntoMilli);
    const tradingDay = await tradingDayAt(tx, openedAt);
    await tx.insert(stockDrumOpenings).values({
      id: entry.id,
      tenantId,
      stationId,
      productId: drum.id,
      drumsMilli,
      intoProductId: drum.opensIntoId,
      litresMilli,
      note: upload.note || null,
      openedAt,
      openedBy: context.userId,
      tradingDay,
      deviceId: context.deviceId,
    });
    const both = { tenantId, stationId, sourceId: entry.id, occurredAt: openedAt, tradingDay };
    await postStock(tx, [
      { ...both, productId: drum.id, quantityMilli: -drumsMilli, entryType: 'drum_out' },
      { ...both, productId: drum.opensIntoId, quantityMilli: litresMilli, entryType: 'drum_in' },
    ]);
    const { onHandMilli } = positionOf(
      await positionsAt(tx, stationId, { productIds: [drum.id] }),
      drum.id,
    );
    await this.audit.record(tx, auditActorFor(context), {
      action: 'stock_drum.open',
      entityType: 'stock_drum_opening',
      entityId: entry.id,
      stationId,
      after: plain({
        productId: drum.id,
        drumsMilli,
        intoProductId: drum.opensIntoId,
        litresMilli,
        onHandAfterMilli: onHandMilli,
      }),
      reason: upload.note || null,
    });
    if (onHandMilli < 0n)
      await this.notifications.raise(tx, {
        tenantId,
        stationId,
        type: 'drum_not_in_stock',
        entityType: 'stock_drum_opening',
        entityId: entry.id,
        dedupeKey: `drum_not_in_stock:${entry.id}`,
        params: { items: drum.name },
        to: await this.notifications.holders(tx, TOLD, stationId),
      });
  }
}
