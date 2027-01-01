import { Injectable, type HttpException, type OnModuleInit } from '@nestjs/common';
import { eq, martSales, receiptEmails, type TenantTx } from '@dip-ledger/db';
import { receiptEmailUpload } from '@dip-ledger/contracts';
import { RateLimiter } from '../common/rate-limiter.js';
import { newRecord } from '../forecourt/shifts/shift-records.js';
import { SyncHandlerRegistry, SyncRejection, type SyncContext } from '../sync/sync-handlers.js';
import { ReceiptEmailQueue } from './receipt-email-queue.js';

type Request = (typeof receiptEmailUpload)['_output'];

/**
 * POS-07: a receipt the customer asked for by email at the till. The device uploads in order, so the sale is
 * already on the server; the worker sends it (ReceiptMailer). The address is kept for this receipt only.
 */
@Injectable()
export class ReceiptEmailsService implements OnModuleInit {
  constructor(
    private readonly handlers: SyncHandlerRegistry,
    private readonly queue: ReceiptEmailQueue,
    private readonly limits: RateLimiter,
  ) {}

  onModuleInit(): void {
    this.handlers.register('receipt_emails', {
      permission: 'mart.sale.record',
      entitlement: 'mart.pos',
      apply: (tx, entry, context) =>
        this.request(tx, entry.id, newRecord(entry, receiptEmailUpload), context),
    });
  }

  private async request(tx: TenantTx, id: string, input: Request, context: SyncContext) {
    const [sale] = await tx
      .select({ stationId: martSales.stationId })
      .from(martSales)
      .where(eq(martSales.id, input.sale_id));
    if (!sale || sale.stationId !== context.stationId)
      throw new SyncRejection('NOT_FOUND', 'The sale is not on the server.');
    await this.limits
      .perInbox('receipt', context.tenantId, input.email)
      .catch((error: HttpException) => {
        throw new SyncRejection('TOO_MANY_EMAILS', error.message);
      });
    await tx.insert(receiptEmails).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      saleId: input.sale_id,
      email: input.email.trim(),
      requestedAt: context.deviceAt,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    this.queue.add({ tenantId: context.tenantId, receiptEmailId: id });
  }
}
