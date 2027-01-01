import { startErrorReports } from '@dip-ledger/error-reports/browser';

// NFR-13 (ADR 0036): runs before the page does. Without an address it does nothing. What may leave is decided in
// @dip-ledger/error-reports.
startErrorReports({
  dsn: process.env.GLITCHTIP_DSN,
  app: 'admin',
  release: process.env.RELEASE,
  environment: process.env.APP_ENVIRONMENT,
});
