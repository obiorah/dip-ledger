import { Injectable } from '@nestjs/common';
import { ExportQueue } from '../reports/export-queue.js';

export const BUSINESS_EXPORTS_QUEUE = 'dip-ledger-business-exports';

/** NFR-08: on a queue of its own, as a big business takes minutes. */
@Injectable()
export class BusinessExportQueue extends ExportQueue {
  constructor() {
    super(BUSINESS_EXPORTS_QUEUE);
  }
}
