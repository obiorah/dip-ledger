// INV-02, INV-11, NFR-25: suppliers, purchase orders and the order's PDF, emailed once by the worker.
import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import sharp from 'sharp';
import type { PurchaseOrderRow, SupplierRow } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { MailService } from '../../src/mail/mail.service.js';
import { PurchaseOrderEmailQueue } from '../../src/mart/purchase-order-email-queue.js';
import { PurchaseOrderMailer } from '../../src/mart/purchase-order-mailer.js';
import { StorageService } from '../../src/storage/storage.service.js';
import { JobsModule } from '../../src/worker.module.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let worker: TestingModule;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let water: string;
let crate: string;
let bread: string;

const read = async <T>(response: Response) => (await response.json()) as T;
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
async function made<T = { id: string }>(as: ApiClient, path: string, body: object): Promise<T> {
  const response = await as.post(path, body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return read<T>(response);
}

const supplier = (more: object = {}) => ({
  name: 'Chivita Distributors',
  contactName: 'Ada Obi',
  phone: '08030000000',
  email: 'orders@chivita.example',
  address: '12 Oba Akran Avenue, Ikeja',
  paymentTermsDays: 30,
  bankName: 'Zenith Bank',
  bankAccountNumber: '1012345678',
  bankAccountName: 'Chivita Distributors Ltd',
  ...more,
});
const order = (supplierId: string, more: object = {}) => ({
  stationId: world.stationId,
  supplierId,
  expectedOn: '2027-01-05',
  note: 'Deliver before 10am',
  lines: [
    // 2.5 packs at ₦1,234.55: ₦3,086.375, rounded once to ₦3,086.38.
    { productId: water, unitId: crate, quantityMilli: '2500', unitCostKobo: '123455' },
    { productId: bread, unitId: null, quantityMilli: '12000', unitCostKobo: '25000' },
  ],
  ...more,
});

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
  worker = await Test.createTestingModule({ imports: [JobsModule] }).compile();
  await worker.init();
});
afterAll(async () => {
  await worker?.close();
  await app?.close();
});

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  water = (
    await made(owner, '/catalogue', {
      name: 'Eva water 75cl',
      unit: 'bottle',
      packs: [{ name: 'Pack of 12', factorMilli: '12000' }],
      vatStatus: 'standard',
    })
  ).id;
  bread = (
    await made(owner, '/catalogue', { name: 'Agege bread', unit: 'loaf', vatStatus: 'zero_rated' })
  ).id;
  crate = (
    await rows<{ id: string }>('SELECT id FROM product_units WHERE product_id = $1', [water])
  )[0]!.id;
});

describe('suppliers', () => {
  it('INV-11 an owner keeps a supplier with contacts, bank details and terms', async () => {
    const made1 = await made<SupplierRow>(owner, '/mart/suppliers', supplier());
    expect(made1).toMatchObject({
      name: 'Chivita Distributors',
      paymentTermsDays: 30,
      bankAccountNumber: '1012345678',
    });
    const list = await read<SupplierRow[]>(await owner.get('/mart/suppliers'));
    expect(list).toEqual([expect.objectContaining({ id: made1.id, bankName: 'Zenith Bank' })]);
    // One name once, whatever its case.
    expect(
      (await owner.post('/mart/suppliers', supplier({ name: 'chivita distributors' }))).status,
    ).toBe(409);
    // A NUBAN has 10 digits.
    expect(
      (await owner.post('/mart/suppliers', supplier({ name: 'B', bankAccountNumber: '12345' })))
        .status,
    ).toBe(400);
  });

  it('INV-11 a station manager sees suppliers to order from, never their bank details or terms, and cannot change them', async () => {
    const { id } = await made<SupplierRow>(owner, '/mart/suppliers', supplier());
    const seen = await read<SupplierRow[]>(await manager.get('/mart/suppliers'));
    expect(seen).toEqual([
      expect.objectContaining({
        id,
        name: 'Chivita Distributors',
        phone: '08030000000',
        paymentTermsDays: null,
        bankName: null,
        bankAccountNumber: null,
        bankAccountName: null,
      }),
    ]);
    expect((await manager.post('/mart/suppliers', supplier({ name: 'Other' }))).status).toBe(403);
    expect((await manager.request('PUT', `/mart/suppliers/${id}`, supplier())).status).toBe(403);
  });

  it('INV-11 a change of bank details is audited with the old and new values', async () => {
    const { id } = await made<SupplierRow>(owner, '/mart/suppliers', supplier());
    const changed = await owner.request(
      'PUT',
      `/mart/suppliers/${id}`,
      supplier({ bankName: 'GTBank', bankAccountNumber: '0123456789' }),
    );
    expect(changed.status).toBe(200);
    const [entry] = await rows<{ before: SupplierRow; after: SupplierRow }>(
      `SELECT before, after FROM audit_log
        WHERE tenant_id = $1 AND action = 'supplier.bank_details.change' AND entity_id = $2`,
      [world.tenantId, id],
    );
    expect(entry!.before).toMatchObject({
      bankName: 'Zenith Bank',
      bankAccountNumber: '1012345678',
    });
    expect(entry!.after).toMatchObject({ bankName: 'GTBank', bankAccountNumber: '0123456789' });
    // A change without the bank is a plain update.
    await owner.request(
      'PUT',
      `/mart/suppliers/${id}`,
      supplier({ bankName: 'GTBank', bankAccountNumber: '0123456789', phone: '0809' }),
    );
    const actions = await rows<{ action: string }>(
      `SELECT action FROM audit_log WHERE tenant_id = $1 AND entity_id = $2 ORDER BY seq`,
      [world.tenantId, id],
    );
    expect(actions.map((row) => row.action)).toEqual([
      'supplier.create',
      'supplier.bank_details.change',
      'supplier.update',
    ]);
  });

  it('INV-11 a supplier is archived, never removed, and drops out of the list', async () => {
    const { id } = await made<SupplierRow>(owner, '/mart/suppliers', supplier());
    expect((await owner.post(`/mart/suppliers/${id}/archive`, { archived: true })).status).toBe(
      200,
    );
    expect(await read<SupplierRow[]>(await owner.get('/mart/suppliers'))).toEqual([]);
    expect(
      await read<SupplierRow[]>(await owner.get('/mart/suppliers?archived=true')),
    ).toHaveLength(1);
    await expect(rows('DELETE FROM suppliers WHERE tenant_id = $1')).rejects.toThrow();
  });
});

describe('purchase orders', () => {
  it('INV-02 an order has supplier, station, expected date, lines and status, numbered PO-00001 on', async () => {
    const { id: supplierId } = await made<SupplierRow>(owner, '/mart/suppliers', supplier());
    const first = await made<PurchaseOrderRow>(manager, '/mart/purchase-orders', order(supplierId));
    expect(first).toMatchObject({
      number: 'PO-00001',
      status: 'draft',
      stationId: world.stationId,
      supplierName: 'Chivita Distributors',
      expectedOn: '2027-01-05',
      totalKobo: String(308_638 + 300_000),
    });
    expect(first.lines).toEqual([
      expect.objectContaining({
        lineNo: 1,
        productName: 'Eva water 75cl',
        unitName: 'Pack of 12',
        factorMilli: '12000',
        quantityMilli: '2500',
        unitCostKobo: '123455',
        lineTotalKobo: '308638',
      }),
      expect.objectContaining({
        lineNo: 2,
        unitName: 'loaf',
        factorMilli: '1000',
        lineTotalKobo: '300000',
      }),
    ]);
    const second = await made<PurchaseOrderRow>(owner, '/mart/purchase-orders', order(supplierId));
    expect(second.number).toBe('PO-00002');
    const list = await read<PurchaseOrderRow[]>(
      await manager.get(`/mart/purchase-orders?stationId=${world.stationId}`),
    );
    expect(list.map((row) => row.number)).toEqual(['PO-00002', 'PO-00001']);
  });

  it('INV-02 an order is for a mart item in its own units, at a station the caller orders for', async () => {
    const { id: supplierId } = await made<SupplierRow>(owner, '/mart/suppliers', supplier());
    const wrongUnit = order(supplierId, {
      lines: [{ productId: bread, unitId: crate, quantityMilli: '1000', unitCostKobo: '100' }],
    });
    expect((await manager.post('/mart/purchase-orders', wrongUnit)).status).toBe(400);
    const twice = order(supplierId, {
      lines: [
        { productId: bread, unitId: null, quantityMilli: '1000', unitCostKobo: '100' },
        { productId: bread, unitId: null, quantityMilli: '2000', unitCostKobo: '100' },
      ],
    });
    expect((await manager.post('/mart/purchase-orders', twice)).status).toBe(400);
    // Not the manager's station: it does not exist for them.
    const elsewhere = order(supplierId, { stationId: world.otherStationId });
    expect((await manager.post('/mart/purchase-orders', elsewhere)).status).toBe(404);
    const theirs = await made<PurchaseOrderRow>(owner, '/mart/purchase-orders', elsewhere);
    expect((await manager.get(`/mart/purchase-orders/${theirs.id}`)).status).toBe(404);
    expect((await manager.get(`/mart/purchase-orders/${theirs.id}/pdf`)).status).toBe(404);
  });

  it('INV-02 sending emails the PDF to the supplier once, through the worker', async () => {
    const { id: supplierId } = await made<SupplierRow>(owner, '/mart/suppliers', supplier());
    const draft = await made<PurchaseOrderRow>(manager, '/mart/purchase-orders', order(supplierId));
    const queue = app.get(PurchaseOrderEmailQueue);
    queue.captured.length = 0;
    const sent = await read<PurchaseOrderRow>(
      await manager.post(`/mart/purchase-orders/${draft.id}/send`, {
        email: 'orders@chivita.example',
      }),
    );
    expect(sent).toMatchObject({
      status: 'sent',
      email: { address: 'orders@chivita.example', status: 'pending' },
    });
    expect(queue.captured).toHaveLength(1);

    const mail = worker.get(MailService);
    mail.sent.length = 0;
    const mailer = worker.get(PurchaseOrderMailer);
    await mailer.send(queue.captured[0]!);
    await mailer.send(queue.captured[0]!);
    expect(mail.sent).toHaveLength(1);
    const [message] = mail.sent;
    expect(message!.to).toBe('orders@chivita.example');
    expect(message!.subject).toBe(`Purchase order PO-00001 from ${world.name}`);
    expect(message!.attachments).toEqual([
      expect.objectContaining({ filename: 'PO-00001.pdf', contentType: 'application/pdf' }),
    ]);
    expect(message!.attachments![0]!.content.subarray(0, 5).toString()).toBe('%PDF-');
    const after = await read<PurchaseOrderRow>(
      await manager.get(`/mart/purchase-orders/${draft.id}`),
    );
    expect(after.email).toMatchObject({ status: 'sent' });

    // Sent once; emailed again only when asked.
    expect(
      (await manager.post(`/mart/purchase-orders/${draft.id}/send`, { email: null })).status,
    ).toBe(409);
  });

  it('NFR-25 INV-02 the PDF is headed by the business, in the brand faces, with ₦ in them', async () => {
    const { id: supplierId } = await made<SupplierRow>(owner, '/mart/suppliers', supplier());
    const draft = await made<PurchaseOrderRow>(manager, '/mart/purchase-orders', order(supplierId));
    const response = await manager.get(`/mart/purchase-orders/${draft.id}/pdf`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toContain('PO-00001.pdf');
    const bytes = Buffer.from(await response.arrayBuffer());
    const text = bytes.toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    // pdfkit writes the title as an object of its own, which /Title points to.
    expect(text).toContain(`(PO-00001 ${world.name})`);
    for (const face of ['PlusJakartaSans', 'Inter', 'IBMPlexMono']) expect(text).toContain(face);
    // Every face the PDF embeds can print the naira sign.
    for (const file of ['plus-jakarta-sans-700', 'inter-400', 'inter-600', 'ibm-plex-mono-500']) {
      const ttf = readFileSync(new URL(`../../assets/fonts/${file}.ttf`, import.meta.url));
      expect(hasGlyph(ttf, 0x20a6), file).toBe(true);
    }
  });

  it('NFR-25 INV-02 the order carries the business’s logo, and goes out without one that is broken', async () => {
    const storage = app.get(StorageService);
    const { id: supplierId } = await made<SupplierRow>(owner, '/mart/suppliers', supplier());
    const draft = await made<PurchaseOrderRow>(manager, '/mart/purchase-orders', order(supplierId));
    const images = async () => {
      const response = await manager.get(`/mart/purchase-orders/${draft.id}/pdf`);
      expect(response.status).toBe(200);
      const text = Buffer.from(await response.arrayBuffer()).toString('latin1');
      return text.match(/\/Subtype \/Image/g)?.length ?? 0;
    };
    const logo = (key: string | null) =>
      withClient(adminUrl, (admin) =>
        admin.query('UPDATE tenants SET logo = $1 WHERE id = $2', [key, world.tenantId]),
      );
    const png = await sharp({ create: { width: 300, height: 90, channels: 3, background: '#0a5' } })
      .png()
      .toBuffer();
    const read = vi.spyOn(storage, 'getSmall').mockResolvedValue(png);
    try {
      expect(await images()).toBe(0);
      await logo('branding/logo-test.png');
      expect(await images()).toBe(1);
      read.mockResolvedValue(Buffer.from('not a picture'));
      expect(await images()).toBe(0);
    } finally {
      read.mockRestore();
      await logo(null);
    }
  });

  it('INV-02 a draft or sent order is cancelled with a reason; its lines and the order stay', async () => {
    const { id: supplierId } = await made<SupplierRow>(owner, '/mart/suppliers', supplier());
    const draft = await made<PurchaseOrderRow>(manager, '/mart/purchase-orders', order(supplierId));
    expect(
      (await manager.post(`/mart/purchase-orders/${draft.id}/cancel`, { reason: '' })).status,
    ).toBe(400);
    const cancelled = await read<PurchaseOrderRow>(
      await manager.post(`/mart/purchase-orders/${draft.id}/cancel`, { reason: 'Wrong supplier' }),
    );
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Wrong supplier' });
    expect(cancelled.lines).toHaveLength(2);
    expect(
      (await manager.post(`/mart/purchase-orders/${draft.id}/cancel`, { reason: 'Again' })).status,
    ).toBe(409);
    expect(
      (await manager.post(`/mart/purchase-orders/${draft.id}/send`, { email: null })).status,
    ).toBe(409);
    await expect(
      rows('UPDATE purchase_order_lines SET quantity_milli = 1 WHERE tenant_id = $1'),
    ).rejects.toThrow();
    await expect(rows('DELETE FROM purchase_orders WHERE tenant_id = $1')).rejects.toThrow();
  });
});

/** The font's cmap (format 4) maps the code point to a glyph. */
function hasGlyph(font: Buffer, codePoint: number): boolean {
  const tables = font.readUInt16BE(4);
  for (let index = 0; index < tables; index += 1) {
    const record = 12 + index * 16;
    if (font.toString('latin1', record, record + 4) !== 'cmap') continue;
    const cmap = font.readUInt32BE(record + 8);
    const count = font.readUInt16BE(cmap + 2);
    for (let sub = 0; sub < count; sub += 1) {
      const offset = cmap + font.readUInt32BE(cmap + 4 + sub * 8 + 4);
      if (font.readUInt16BE(offset) !== 4) continue;
      const segments = font.readUInt16BE(offset + 6) / 2;
      const ends = offset + 14;
      const starts = ends + segments * 2 + 2;
      for (let s = 0; s < segments; s += 1) {
        const end = font.readUInt16BE(ends + s * 2);
        const begin = font.readUInt16BE(starts + s * 2);
        if (codePoint >= begin && codePoint <= end) return true;
      }
    }
  }
  return false;
}
