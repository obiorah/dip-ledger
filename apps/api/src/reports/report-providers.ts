import type { Provider } from '@nestjs/common';
import { AttendantsReport } from './attendants.report.js';
import { DailySalesReport } from './daily-sales.report.js';
import { CardCheckReport } from './bank/card-check.report.js';
import { LodgementsReport } from './bank/lodgements.report.js';
import { GrossMarginReport } from './margin/gross-margin.report.js';
import { StationProfitReport } from './margin/station-profit.report.js';
import { StationLogReports } from './nmdpra/station-logs.report.js';
import { StockRecordReports } from './nmdpra/stock-records.report.js';
import { OverviewService } from './overview.service.js';
import { PaymentMixReport } from './payment-mix.report.js';
import { ReportLogos } from './report-logo.js';
import { ReportRegistry } from './report-registry.js';
import { ReportsService } from './reports.service.js';
import { WetStockReport } from './wet-stock.report.js';
import { ShopLossReports } from './shop/shop-losses.report.js';
import { ShopSalesReports } from './shop/shop-sales.report.js';
import { ShopStockReports } from './shop/shop-stock.report.js';

/**
 * Every report, and what it reads with. The API (ReportsModule) and the worker (JobsModule) both take this list, because
 * the worker makes the big exports (RPT-12). A new report adds its class here, with any reader it needs that asks
 * only for the database: a report registered anywhere else could not be exported in the background, and
 * test/reports/report-exports.test.ts fails.
 */
export const REPORT_PROVIDERS: Provider[] = [
  ReportRegistry,
  ReportLogos,
  ReportsService,
  OverviewService,
  PaymentMixReport,
  DailySalesReport,
  WetStockReport,
  AttendantsReport,
  GrossMarginReport,
  StationProfitReport,
  ShopSalesReports,
  ShopStockReports,
  ShopLossReports,
  LodgementsReport,
  CardCheckReport,
  StockRecordReports,
  StationLogReports,
];
