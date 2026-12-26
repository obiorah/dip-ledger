import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, barcodes, eq, products, type TenantTx } from '@dip-ledger/db';
import { barcodeLinkUpload } from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { newRecord } from '../forecourt/shifts/shift-records.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../sync/sync-handlers.js';

type Link = (typeof barcodeLinkUpload)['_output'];

/** POS-04: a barcode linked to an item at the till, by someone who may change the catalogue. */
@Injectable()
export class BarcodeLinksService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.handlers.register('barcode_links', {
      permission: 'product.catalogue.manage',
      entitlement: 'mart.pos',
      apply: (tx, entry, context) =>
        this.link(tx, entry.id, newRecord(entry, barcodeLinkUpload), context),
    });
  }

  private async link(tx: TenantTx, id: string, input: Link, context: SyncContext) {
    const [product] = await tx
      .select({ id: products.id, kind: products.kind, archivedAt: products.archivedAt })
      .from(products)
      .where(eq(products.id, input.product_id));
    if (!product || product.kind !== 'mart' || product.archivedAt)
      throw new SyncRejection('NOT_FOUND', 'The item is not in the mart catalogue.');
    const [taken] = await tx
      .select({ productId: barcodes.productId })
      .from(barcodes)
      .where(and(eq(barcodes.tenantId, context.tenantId), eq(barcodes.code, input.code)));
    // Linked twice to the same item (two tills at once): nothing to add.
    if (taken?.productId === input.product_id) return;
    if (taken)
      throw new SyncRejection('BARCODE_TAKEN', `Barcode ${input.code} is already another item’s.`);
    await tx
      .insert(barcodes)
      .values({ id, tenantId: context.tenantId, productId: input.product_id, code: input.code });
    await this.audit.record(tx, auditActorFor(context), {
      action: 'barcode.link',
      entityType: 'barcode',
      entityId: id,
      stationId: context.stationId,
      before: null,
      after: { productId: input.product_id, code: input.code },
      deviceAt: context.deviceAt,
    });
  }
}
