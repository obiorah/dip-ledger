// BR-SUB-03: what a business can still do while it is read-only. One table for every write the API serves and every
// table a device uploads to. A write that is not listed is refused, and test/billing/read-only.test.ts fails
// until it is, so a new endpoint has to be thought about.
//
// Allowed: finishing what is open (closing a shift or till, approving, counting), recording what has physically
// happened to fuel, stock or money, keeping the business safe (staff, devices and PINs taken away), and paying.
// Blocked: new shifts, tills, orders and price changes, and anything that starts or sets up something new.
//
// TODO(PRD-GAP): BR-SUB-03 names only shifts, tills, orders and prices. Setup, staff invitations, the catalogue,
// suppliers, promotions, new counts and new transfers are blocked as the safe reading of "read-only".

export type ReadOnlyAccess = 'allowed' | 'blocked';

export const READ_ONLY_ROUTES: Readonly<Record<string, ReadOnlyAccess>> = {
  // Signing up, in and out. None of these belongs to the business that is read-only.
  'POST /sign-up': 'allowed',
  'POST /sign-up/resend': 'allowed',
  'POST /sign-up/verify': 'allowed',
  'ALL /auth/*path': 'allowed',
  'POST /invitations/accept': 'allowed',
  'POST /invitations/redeem-code': 'allowed',
  'POST /device/sign-in': 'allowed',
  'POST /device/change-pin': 'allowed',
  // The platform console: its admins are no business's people (ADR 0031).
  'ALL /platform/auth/*path': 'allowed',
  'POST /platform/contacts/export': 'allowed',
  'POST /platform/licences/:id/decision': 'allowed',
  'POST /platform/tenants/:id/trial': 'allowed',
  'POST /platform/tenants/:id/coupon': 'allowed',
  'POST /platform/tenants/:id/transfers/:billId': 'allowed',
  'POST /platform/tenants/:id/suspension': 'allowed',
  'POST /platform/tenants/:id/overrides': 'allowed',
  'POST /platform/tenants/:id/overrides/:overrideId/end': 'allowed',
  'PUT /platform/settings/company': 'allowed',
  'PUT /platform/settings/providers/paystack': 'allowed',
  'PUT /platform/settings/providers/email': 'allowed',
  'POST /platform/settings/providers/paystack/back': 'allowed',
  'POST /platform/settings/providers/email/back': 'allowed',
  'POST /platform/settings/providers/paystack/check': 'allowed',
  'POST /platform/settings/providers/email/test': 'allowed',
  'POST /platform/settings/vat-rates': 'allowed',
  'POST /platform/settings/min-app-versions': 'allowed',
  'POST /platform/tenants/:id/support': 'allowed',
  // ADM-06: help is needed most when something is wrong. What support writes goes through this table too.
  'POST /support/grants': 'allowed',
  'POST /support/grants/:id/end': 'allowed',
  'POST /support/page-views': 'allowed',
  'POST /support/leave': 'allowed',
  // ONB-06: verification never stands in anybody's way.
  'POST /stations/:id/licence/upload': 'allowed',
  'POST /stations/:id/licence': 'allowed',
  // Paying.
  'POST /billing/plan': 'allowed',
  'POST /billing/quote': 'allowed',
  'POST /billing/pay': 'allowed',
  'POST /billing/returned': 'allowed',
  'POST /billing/cancel': 'allowed',
  'DELETE /billing/authorization': 'allowed',
  'POST /billing/paystack/webhook': 'allowed',
  // Staff and devices: nobody new, but access can always be taken away or mended.
  'POST /staff/invitations': 'blocked',
  // A person's own numbers, and a manager's: how Dip Ledger reaches a business that has to pay.
  'PUT /me/contact': 'allowed',
  'POST /me/contact/put-away': 'allowed',
  'PUT /staff/:membershipId/contact': 'allowed',
  'POST /staff/invitations/:id/revoke': 'allowed',
  'POST /staff/:membershipId/deactivate': 'allowed',
  'POST /staff/:membershipId/reactivate': 'blocked',
  'POST /staff/:membershipId/roles': 'blocked',
  'POST /staff/:membershipId/roles/:assignmentId/revoke': 'allowed',
  'POST /staff/:membershipId/pin/reset': 'allowed',
  'POST /staff/:membershipId/pin/unlock': 'allowed',
  // Nobody is signed in there, so the guard has no business to look at. It needs a code, and none is given out.
  'POST /device/register': 'allowed',
  'POST /devices/registration-codes': 'blocked',
  'POST /devices/:id/revoke': 'allowed',
  // Company details go on the invoice.
  'PATCH /settings': 'allowed',
  'POST /settings/logo-upload': 'allowed',
  'POST /settings/logo': 'allowed',
  'POST /setup/dismiss': 'allowed',
  // Devices keep syncing. What is in an upload has its own table below.
  'POST /sync/token': 'allowed',
  'POST /sync/upload': 'allowed',
  'POST /sync/decisions': 'allowed',
  'POST /sync/attention/dealt': 'allowed',
  'POST /sync/attention/:id/approve': 'allowed',
  'POST /sync/attention/:id/refuse': 'allowed',
  // Shifts and tills that are open, or closed and not yet settled.
  'POST /shifts/approvals/:declarationId/decision': 'allowed',
  'POST /shifts/:shiftId/reopen': 'allowed',
  'POST /shifts/:shiftId/corrections': 'allowed',
  'POST /shifts/terminal-totals': 'allowed',
  'POST /mart/tills/:tillId/decision': 'allowed',
  'POST /nozzles/:id/meter-resets': 'allowed',
  'POST /meter-resets/photo-upload': 'allowed',
  'POST /pumps/:id/service': 'allowed',
  // The station, its prices and its catalogue.
  'POST /stations': 'blocked',
  'PATCH /stations/:id': 'allowed', // archiving one brings the next bill down (BIL-06)
  'POST /stations/:id/tanks': 'blocked',
  'POST /stations/:id/pumps': 'blocked',
  'PATCH /tanks/:id': 'blocked',
  'PUT /tanks/:id/calibration': 'blocked',
  'PATCH /pumps/:id': 'blocked',
  'POST /pumps/:id/nozzles': 'blocked',
  'PATCH /nozzles/:id': 'blocked',
  'POST /products': 'blocked',
  'PATCH /products/:id': 'blocked',
  'POST /catalogue/categories': 'blocked',
  'POST /catalogue/categories/starter': 'blocked',
  'PATCH /catalogue/categories/:id': 'blocked',
  'POST /catalogue/custom-fields': 'blocked',
  'PATCH /catalogue/custom-fields/:id': 'blocked',
  'POST /catalogue/import/check': 'blocked',
  'POST /catalogue/import': 'blocked',
  'POST /catalogue': 'blocked',
  'PATCH /catalogue/:id': 'blocked', // it can set a price
  'POST /prices': 'blocked',
  'POST /prices/:id/cancel': 'blocked',
  'POST /prices/return-to-company': 'blocked',
  'POST /wet-stock/tolerances': 'blocked',
  // Notices.
  'POST /notifications/read': 'allowed',
  'PUT /notifications/preferences': 'allowed',
  'POST /notifications/push': 'allowed',
  'POST /notifications/push/off': 'allowed',
  // Fuel that was delivered, and expenses that were asked for.
  'POST /deliveries/:deliveryId/costs': 'allowed',
  'POST /deliveries/claims/:claimId/decision': 'allowed',
  'POST /documents/uploads': 'allowed',
  'POST /documents/stored': 'allowed',
  'POST /expenses/:expenseId/decision': 'allowed',
  'POST /expenses/categories': 'blocked',
  'PATCH /expenses/categories/:categoryId': 'blocked',
  'PUT /expenses/settings/:stationId': 'blocked',
  // The shop.
  'PUT /mart/quick-keys': 'blocked',
  'PATCH /mart/settings': 'blocked',
  'POST /mart/promotions': 'blocked',
  'POST /mart/promotions/:promotionId/stop': 'blocked', // it changes the price at the till
  'POST /mart/suppliers': 'blocked',
  'PUT /mart/suppliers/:id': 'blocked',
  'POST /mart/suppliers/:id/archive': 'blocked',
  'POST /mart/purchase-orders': 'blocked',
  'POST /mart/purchase-orders/:id/send': 'blocked',
  'POST /mart/purchase-orders/:id/cancel': 'allowed',
  'POST /mart/goods-receipts': 'allowed',
  'POST /mart/goods-receipts/:id/decide': 'allowed',
  'POST /mart/goods-receipts/:id/reverse': 'allowed',
  'POST /mart/stock-counts': 'blocked',
  'POST /mart/stock-counts/:id/entries': 'allowed',
  'POST /mart/stock-counts/:id/submit': 'allowed',
  'POST /mart/stock-counts/:id/decide': 'allowed',
  'POST /mart/stock-counts/:id/cancel': 'allowed',
  'POST /mart/write-offs': 'allowed',
  'POST /mart/write-offs/:id/decide': 'allowed',
  'POST /mart/transfers': 'blocked',
  'POST /mart/transfers/:id/arrival': 'allowed',
  'PUT /mart/adjustment-limit': 'blocked',
  'PATCH /mart/stock-alert-settings': 'blocked',
  'POST /mart/suppliers/:id/invoices': 'allowed',
  'POST /mart/suppliers/:id/payments': 'allowed',
  'POST /mart/supplier-invoices/:id/void': 'allowed',
  'POST /mart/supplier-payments/:id/reverse': 'allowed',
};

/**
 * The tables a device uploads to. "Blocked" refuses only what was made after the device said it knows
 * (SyncUploadService): what an honest phone recorded before then is accepted and flagged (BR-SUB-09).
 */
export const READ_ONLY_SYNC_TABLES: Readonly<Record<string, ReadOnlyAccess>> = {
  shifts: 'blocked',
  till_sessions: 'blocked',
  // An open shift runs on and closes.
  fuel_sales: 'allowed',
  fuel_sale_voids: 'allowed',
  shift_price_readings: 'allowed',
  pump_tests: 'allowed',
  shift_closings: 'allowed',
  shift_declarations: 'allowed',
  shift_decisions: 'allowed',
  terminal_totals: 'allowed',
  pump_service_events: 'allowed',
  // An open till does too.
  mart_sales: 'allowed',
  mart_sale_voids: 'allowed',
  mart_returns: 'allowed',
  receipt_emails: 'allowed',
  till_closings: 'allowed',
  till_decisions: 'allowed',
  barcode_links: 'allowed',
  // What has happened to fuel, stock and cash.
  dips: 'allowed',
  deliveries: 'allowed',
  tank_transfers: 'allowed',
  tank_transfer_arrivals: 'allowed',
  goods_receipts: 'allowed',
  stock_write_offs: 'allowed',
  stock_transfers: 'allowed',
  stock_transfer_arrivals: 'allowed',
  stock_count_entries: 'allowed',
  expenses: 'allowed',
  expense_decisions: 'allowed',
  notification_reads: 'allowed',
};
