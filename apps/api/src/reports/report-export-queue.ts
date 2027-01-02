import { Injectable } from '@nestjs/common';
import { EXPORT_TRIES, ExportQueue, type ExportJob } from './export-queue.js';

// RPT-12: exports of more than 10,000 rows have their own queue, so a long one never holds up a notification.

export const REPORT_EXPORTS_QUEUE = 'dip-ledger-report-exports';
export const REPORT_EXPORT_TRIES = EXPORT_TRIES;
export type ReportExportJob = ExportJob;

@Injectable()
export class ReportExportQueue extends ExportQueue {
  constructor() {
    super(REPORT_EXPORTS_QUEUE);
  }
}
