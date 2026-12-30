// pnpm db:seed --mart-stock (also the last step of --walk): the shop stock P1.6's walk needs at Sunrise
// (INV-01 to INV-13). Like --walk it runs only against a local database and a local API, and every record
// goes up through the API the way the back office sends it, signed in as the person who would do it:
//
//   Suppliers     Chivita Distributors, Lagos Snacks Ltd and AutoCare Supplies, with terms and bank details
//   Order         one to Chivita for water, juice and soft drinks, received in two parts; the juice of the
//                 first part in two batches, one near its expiry date (INV-09)
//   Receipts      snacks and car care received without an order
//   Count         a cycle count of three snacks, one biscuit short: within the limit, so it posts
//   Write-offs    2 plantain chips damaged (posts), 1 chocolate stolen (waits for the manager)
//   Transfers     Ikeja to Lekki: water and soft drinks on the way; biscuits arrived one short
//   Money         Chivita's first delivery invoiced and part paid (INV-12)
//
// Running it again adds nothing once Chivita is a supplier. It never changes or removes a record, but for
// turning on expiry dates for the water and the juice.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { addDays, tradingDayOf } from '@dip-ledger/domain';
import { requireEnv } from '../src/env.js';
import type { TenantDatabase } from '../src/tenant.js';
import { local } from './seed-today.js';

const id = (n: number) => `5eed0000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const TENANT = id(100);
const IKEJA = id(101);
const LEKKI = id(102);
const PASSWORD = 'dipledger-demo';
const OWNER = 'owner.sunrise@example.com';
const MANAGER = 'manager.sunrise@example.com';
const STOREKEEPER = 'store.sunrise@example.com';

/** The seeded catalogue's items used here, by SKU (seed-setup.ts seedMart). */
const SKU = {
  softDrink: 'DEMO-0001',
  water: 'DEMO-0002',
  juice: 'DEMO-0004',
  biscuits: 'DEMO-0005',
  chips: 'DEMO-0006',
  chocolate: 'DEMO-0007',
  coolant: 'DEMO-0014',
} as const;
type Item = keyof typeof SKU;

/** Whole base units in thousandths, and naira in kobo, as text for the API. */
const units = (n: number) => String(n * 1000);
const naira = (n: number) => String(n * 100);

interface Session {
  post<T>(path: string, body: object): Promise<T>;
}

/** A back-office sign-in: the cookie the web would hold, at Sunrise. */
async function signIn(apiUrl: string, appUrl: string, email: string): Promise<Session> {
  const cookies = new Map<string, string>();
  const call = async (path: string, body: object) => {
    const response = await fetch(new URL(path, apiUrl), {
      method: 'POST',
      headers: {
        origin: appUrl,
        'content-type': 'application/json',
        ...(cookies.size > 0
          ? { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') }
          : {}),
      },
      body: JSON.stringify(body),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const at = pair!.indexOf('=');
      cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    if (response.status !== 200 && response.status !== 201)
      throw new Error(`${email}: POST ${path} gave ${response.status} ${await response.text()}`);
    return response.json() as Promise<unknown>;
  };
  await call('/auth/sign-in/email', { email, password: PASSWORD });
  await call('/auth/organization/set-active', { organizationId: TENANT });
  return { post: <T>(path: string, body: object) => call(path, body) as Promise<T> };
}

const supplier = (name: string, contactName: string, terms: number, account: string) => ({
  name,
  contactName,
  phone: '0800 000 0000',
  email: null,
  address: 'Demo Industrial Estate, Lagos',
  paymentTermsDays: terms,
  bankName: 'Demo Bank',
  bankAccountNumber: account,
  bankAccountName: name,
});

interface Order {
  id: string;
  lines: { id: string; productId: string }[];
}
interface Receipt {
  id: string;
}
interface Transfer {
  id: string;
  lines: { id: string; productId: string }[];
}

export async function seedMartStock(db: TenantDatabase): Promise<void> {
  const apiUrl = requireEnv('API_URL');
  const appUrl = requireEnv('APP_URL');
  local(requireEnv('DATABASE_URL'), 'DATABASE_URL');
  local(apiUrl, 'API_URL');

  const found = await db.withTenant({ tenantId: TENANT, userId: null }, async (tx) => {
    const [tenant] = (
      await tx.execute<{ start: string }>(sql`
        SELECT trading_day_start::text AS start FROM tenants WHERE id = ${TENANT}`)
    ).rows;
    if (!tenant) throw new Error('Sunrise Fuels is not seeded. Run pnpm db:seed first.');
    const [done] = (
      await tx.execute<{ id: string; paid: boolean }>(sql`
        SELECT s.id, EXISTS (SELECT 1 FROM supplier_payments p WHERE p.supplier_id = s.id) AS paid
          FROM suppliers s WHERE s.name = 'Chivita Distributors'`)
    ).rows;
    // The payment is the last step: without it an earlier run stopped part way, and the records are not
    // changed or removed to finish it.
    if (done && !done.paid)
      throw new Error(
        'An earlier --mart-stock run stopped part way. Start again from a fresh database: pnpm db:seed, then --mart-stock.',
      );
    const items = (
      await tx.execute<{ id: string; sku: string }>(sql`
        SELECT id, sku FROM products
         WHERE sku IN (${sql.join(
           Object.values(SKU).map((sku) => sql`${sku}`),
           sql`, `,
         )})`)
    ).rows;
    if (!done)
      // INV-09: batches and expiry dates only for items that track them.
      await tx.execute(sql`
        UPDATE products SET track_expiry = true WHERE sku IN (${SKU.water}, ${SKU.juice})`);
    return { start: tenant.start.slice(0, 5), done: Boolean(done), items };
  });
  if (found.done) {
    console.log('Sunrise already has its shop stock (Chivita is a supplier): nothing added.');
    return;
  }
  const item = Object.fromEntries(
    (Object.keys(SKU) as Item[]).map((key) => {
      const row = found.items.find((each) => each.sku === SKU[key]);
      if (!row) throw new Error(`The demo catalogue has no ${SKU[key]}. Run pnpm db:seed first.`);
      return [key, row.id];
    }),
  ) as Record<Item, string>;
  const today = tradingDayOf(new Date(), found.start);

  const owner = await signIn(apiUrl, appUrl, OWNER);
  const manager = await signIn(apiUrl, appUrl, MANAGER);
  const store = await signIn(apiUrl, appUrl, STOREKEEPER);

  // INV-11: the suppliers, made by the owner (bank details need supplier.manage).
  const chivita = await owner.post<{ id: string }>(
    '/mart/suppliers',
    supplier('Chivita Distributors', 'Ifeoma Obi', 30, '0123456789'),
  );
  const snacks = await owner.post<{ id: string }>(
    '/mart/suppliers',
    supplier('Lagos Snacks Ltd', 'Yusuf Bello', 14, '0234567891'),
  );
  const autocare = await owner.post<{ id: string }>(
    '/mart/suppliers',
    supplier('AutoCare Supplies', 'Emeka Nnamdi', 0, '0345678912'),
  );

  // INV-02: the order, sent; INV-03 INV-04: received in two parts by the storekeeper.
  const draft = await manager.post<Order>('/mart/purchase-orders', {
    stationId: IKEJA,
    supplierId: chivita.id,
    expectedOn: today,
    note: 'Weekly drinks',
    lines: [
      { productId: item.water, unitId: null, quantityMilli: units(48), unitCostKobo: naira(150) },
      { productId: item.juice, unitId: null, quantityMilli: units(24), unitCostKobo: naira(450) },
      {
        productId: item.softDrink,
        unitId: null,
        quantityMilli: units(24),
        unitCostKobo: naira(250),
      },
    ],
  });
  const order = await manager.post<Order>(`/mart/purchase-orders/${draft.id}/send`, {
    email: null,
  });
  const lineOf = (productId: string) =>
    order.lines.find((line) => line.productId === productId)!.id;
  const receiptLine = (
    productId: string,
    quantity: number,
    cost: number,
    batch: { batchNo: string; expiresOn: string } | null = null,
  ) => ({
    orderLineId: lineOf(productId),
    productId,
    unitId: null,
    quantityMilli: units(quantity),
    unitCostKobo: naira(cost),
    batchNo: batch?.batchNo ?? '',
    expiresOn: batch?.expiresOn ?? null,
  });
  const first = await store.post<Receipt>('/mart/goods-receipts', {
    stationId: IKEJA,
    supplierId: chivita.id,
    orderId: order.id,
    supplierInvoiceNo: 'CHV-2201',
    note: 'First part: the rest comes next week',
    lines: [
      receiptLine(item.water, 24, 150, { batchNo: 'W-881', expiresOn: addDays(today, 200) }),
      // Near expiry within the tenant's 30 days, and a later batch of the same juice.
      receiptLine(item.juice, 6, 450, { batchNo: 'J-101', expiresOn: addDays(today, 10) }),
      receiptLine(item.juice, 6, 450, { batchNo: 'J-102', expiresOn: addDays(today, 90) }),
      receiptLine(item.softDrink, 24, 250),
    ],
  });
  await store.post<Receipt>('/mart/goods-receipts', {
    stationId: IKEJA,
    supplierId: chivita.id,
    orderId: order.id,
    supplierInvoiceNo: 'CHV-2214',
    note: 'Second part',
    lines: [
      receiptLine(item.water, 24, 160, { batchNo: 'W-902', expiresOn: addDays(today, 220) }),
      receiptLine(item.juice, 12, 450, { batchNo: 'J-140', expiresOn: addDays(today, 120) }),
    ],
  });

  // INV-03: goods that came without an order.
  const loose = (productId: string, quantity: number, cost: number) => ({
    orderLineId: null,
    productId,
    unitId: null,
    quantityMilli: units(quantity),
    unitCostKobo: naira(cost),
    batchNo: '',
    expiresOn: null,
  });
  await manager.post<Receipt>('/mart/goods-receipts', {
    stationId: IKEJA,
    supplierId: snacks.id,
    orderId: null,
    supplierInvoiceNo: 'LS-0417',
    note: '',
    lines: [
      loose(item.biscuits, 40, 150),
      loose(item.chips, 30, 120),
      loose(item.chocolate, 20, 300),
    ],
  });
  await store.post<Receipt>('/mart/goods-receipts', {
    stationId: IKEJA,
    supplierId: autocare.id,
    orderId: null,
    supplierInvoiceNo: 'AC-77',
    note: '',
    lines: [loose(item.coolant, 10, 1800)],
  });

  // INV-05 INV-06: a cycle count of the snacks, one biscuit short (₦150, within the limit: it posts).
  const count = await store.post<{ id: string }>('/mart/stock-counts', {
    stationId: IKEJA,
    kind: 'cycle',
    productIds: [item.biscuits, item.chips, item.chocolate],
    note: 'Snacks shelf',
  });
  await store.post(`/mart/stock-counts/${count.id}/entries`, {
    entries: [
      { id: randomUUID(), productId: item.biscuits, countedMilli: units(39) },
      { id: randomUUID(), productId: item.chips, countedMilli: units(30) },
      { id: randomUUID(), productId: item.chocolate, countedMilli: units(20) },
    ],
  });
  await store.post(`/mart/stock-counts/${count.id}/submit`, {});

  // INV-07: damaged chips post within the limit; theft always waits for an approver.
  await store.post('/mart/write-offs', {
    id: randomUUID(),
    stationId: IKEJA,
    productId: item.chips,
    quantityMilli: units(2),
    reason: 'damaged',
    note: 'Torn packs',
  });
  await store.post('/mart/write-offs', {
    id: randomUUID(),
    stationId: IKEJA,
    productId: item.chocolate,
    quantityMilli: units(1),
    reason: 'theft',
    note: 'Missing from the counter display',
  });

  // INV-10: one transfer on the way to Lekki, and one arrived with a difference.
  await manager.post<Transfer>('/mart/transfers', {
    id: randomUUID(),
    stationId: IKEJA,
    toStationId: LEKKI,
    note: 'Lekki ran out of drinks',
    lines: [
      { productId: item.water, quantityMilli: units(6) },
      { productId: item.softDrink, quantityMilli: units(6) },
    ],
  });
  const short = await manager.post<Transfer>('/mart/transfers', {
    id: randomUUID(),
    stationId: IKEJA,
    toStationId: LEKKI,
    note: '',
    lines: [{ productId: item.biscuits, quantityMilli: units(5) }],
  });
  await owner.post(`/mart/transfers/${short.id}/arrival`, {
    id: randomUUID(),
    note: 'One pack missing from the box',
    lines: [{ lineId: short.lines[0]!.id, receivedMilli: units(4) }],
  });

  // INV-12: Chivita's first part invoiced (24 × ₦150 + 12 × ₦450 + 24 × ₦250 = ₦15,000) and part paid.
  // The invoice's id is made here, as the web makes it; the answer is the supplier's statement.
  const invoiceId = randomUUID();
  await owner.post(`/mart/suppliers/${chivita.id}/invoices`, {
    id: invoiceId,
    invoiceNo: 'CHV-2201',
    invoiceDate: today,
    receiptIds: [first.id],
    note: '',
  });
  await owner.post(`/mart/suppliers/${chivita.id}/payments`, {
    id: randomUUID(),
    paidOn: today,
    method: 'transfer',
    reference: 'TRF-55120',
    note: '',
    allocations: [{ invoiceId, amountKobo: naira(10000) }],
  });

  console.log(
    'Sunrise Ikeja shop stock: 3 suppliers, an order received in two parts, 2 receipts without an order, ' +
      'a count, 2 write-offs (1 waiting), 2 transfers to Lekki (1 on the way) and an invoice part paid.',
  );
}
