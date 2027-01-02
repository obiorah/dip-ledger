// NFR-06: what runs without a request, and what the server says over the open connection, for the security table. Jobs
// are put in Redis by the API alone, which is on no public network; no address of the API takes one. table.test.ts
// fails while one that the code has is missing here.

interface Work {
  does: string;
  /** Who can cause it, and whose data it sees. */
  by: string;
  proof: string;
}

const ONE = 'the API or the job before it, for one business; runs inside `withTenant`';
const EVERY =
  'the clock; takes its turn from a table of names and dates, then `withTenant` for each';

/** By the class that takes the work, and the name of the job where there are several. */
export const JOBS: Record<string, Work> = {
  'JobRunner deliver': {
    does: 'Sends the push messages and emails that wait',
    by: ONE,
    proof: 'notifications/notifications.test.ts',
  },
  'JobRunner receipts': {
    does: 'Asks Expo what became of its messages',
    by: ONE,
    proof: 'notifications/notifications.test.ts',
  },
  'JobRunner check': {
    does: 'Looks for shifts open too long',
    by: ONE,
    proof: 'notifications/notifications.test.ts',
  },
  'JobRunner tanks': {
    does: 'Looks at tanks, devices, stock and the daily summary',
    by: ONE,
    proof: 'notifications/tank-alerts.test.ts',
  },
  ReceiptEmailRunner: {
    does: 'Emails a receipt to the address typed at the till',
    by: ONE,
    proof: 'mart/till-receipts.test.ts',
  },
  PurchaseOrderEmailRunner: {
    does: 'Emails a purchase order to its supplier',
    by: ONE,
    proof: 'mart/purchase-orders.test.ts',
  },
  ReportExportRunner: {
    does: 'Makes a large report’s file, and takes it away after its time',
    by: `${ONE}, as the person who asked`,
    proof: 'reports/report-exports.test.ts',
  },
  BusinessExportRunner: {
    does: 'Makes the file with all records of a business, and takes it away after its time',
    by: `${ONE}, asked by somebody who must still be an owner`,
    proof: 'business-export/business-export.test.ts',
  },
  BillingWorker: {
    does: 'Charges subscriptions that are due and sends their emails',
    by: EVERY,
    proof: 'billing/billing.test.ts',
  },
  FirstStepsWorker: {
    does: 'Counts the first steps of new businesses, without names',
    by: EVERY,
    proof: 'onboarding/first-steps.test.ts',
  },
  SampleEraserWorker: {
    does: 'Erases sample businesses whose owner asked for it, and nothing else',
    by: 'the clock; its own database role, which can touch samples alone',
    proof: 'onboarding/sample.test.ts',
  },
};

/** What the server says on `/live`. The page can say nothing: whatever it sends is not read. */
export const MESSAGES: Record<string, Work> = {
  changed: {
    does: 'Says that something was recorded in the business, not what nor where; at most once in two seconds',
    by: 'every signed-in member, from our own page, in that active business; at most 30 minutes, then asked again',
    proof: 'notifications/notifications.test.ts',
  },
  inbox: {
    does: 'Says that the person’s inbox changed, and no more',
    by: 'a signed-in member, from our own page, in their active business; at most 30 minutes, then asked again',
    proof: 'notifications/notifications.test.ts',
  },
};
