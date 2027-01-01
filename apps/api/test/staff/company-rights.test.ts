// ROLE-02: a role held at one station, tried on what every station of the business shares.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';

const adminUrl = inject('testDatabase').adminUrl;
let app: INestApplication;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
/** Accountant at Main alone. */
let accountant: ApiClient;

beforeAll(async () => {
  const booted = await bootApp();
  app = booted.app;
  world = await createWorld(adminUrl, { label: 'company-rights' });
  owner = await signIn(booted.baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(booted.baseUrl, world.manager.email, world.tenantId);
  const given = await owner.post(`/staff/${world.attendant.membershipId}/roles`, {
    role: 'accountant',
    stationId: world.stationId,
  });
  expect(given.status).toBe(201);
  accountant = await signIn(booted.baseUrl, world.attendant.email, world.tenantId);
});
afterAll(() => app?.close());

const SUPPLIER = {
  name: 'Lagos Wholesale',
  contactName: null,
  phone: null,
  email: null,
  address: null,
  paymentTermsDays: 30,
  bankName: 'First Bank',
  bankAccountNumber: '0123456789',
  bankAccountName: 'Lagos Wholesale',
};

it('ROLE-02 INV-11 a supplier’s bank details and money need the permission for the whole business', async () => {
  const made = await owner.post('/mart/suppliers', SUPPLIER);
  expect(made.status).toBe(201);
  const { id } = (await made.json()) as { id: string };
  const tried = [
    await accountant.request('PUT', `/mart/suppliers/${id}`, {
      ...SUPPLIER,
      bankAccountNumber: '9999999999',
    }),
    await accountant.post('/mart/suppliers', { ...SUPPLIER, name: 'Another' }),
    await accountant.post(`/mart/suppliers/${id}/archive`, { archived: true }),
    await accountant.get(`/mart/suppliers/${id}/statement`),
    await accountant.get('/mart/supplier-balances'),
    await accountant.post(`/mart/suppliers/${id}/payments`, {}),
  ];
  expect(tried.map(({ status }) => status)).toEqual(tried.map(() => 403));
  const list = (await (await owner.get('/mart/suppliers')).json()) as {
    bankAccountNumber: string;
  }[];
  expect(list.map((row) => row.bankAccountNumber)).toEqual(['0123456789']);
});

it('ROLE-02 SET-03 the catalogue and the bank accounts are changed by holders for the whole business', async () => {
  const tried = [
    await accountant.post('/catalogue/categories', { name: 'Theirs', parentId: null }),
    await accountant.patch(`/catalogue/${randomUUID()}`, { archived: true }),
    await accountant.post('/bank/accounts', {
      bankName: 'First Bank',
      name: 'Main',
      lastDigits: '4821',
    }),
    await accountant.patch(`/bank/accounts/${randomUUID()}`, { archived: true }),
  ];
  expect(tried.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
});

it('ROLE-02 nobody gives or takes away a role that may do more than they may there', async () => {
  const roles = `/staff/${world.manager.membershipId}/roles`;
  const own = await manager.post(roles, { role: 'accountant', stationId: world.stationId });
  expect(own.status).toBe(403);
  const invited = await manager.post('/staff/invitations', {
    name: 'A friend',
    roles: [{ role: 'accountant', stationId: world.stationId }],
  });
  expect(invited.status).toBe(403);
  // CTO decision, 16 Dec 2026: the roles that work at the station stay theirs to give, a manager's included.
  for (const role of ['station_manager', 'storekeeper', 'mart_cashier', 'pump_attendant']) {
    const given = await manager.post('/staff/invitations', {
      name: `New ${role}`,
      ...(role === 'station_manager' ? { phone: '08031234567', email: 'new@example.com' } : {}),
      roles: [{ role, stationId: world.stationId }],
    });
    expect([role, given.status, given.status === 201 ? '' : await given.text()]).toEqual([
      role,
      201,
      '',
    ]);
  }
});

it('BR-MRT-01 WET-03 the audit log hides costs from whoever may not see them elsewhere', async () => {
  await withClient(adminUrl, (admin) =>
    admin.query(
      `INSERT INTO audit_log (tenant_id, user_id, station_id, action, entity_type, before, after)
       VALUES ($1, $2, $3, 'delivery.cost', 'delivery', '{"freightKobo":"777001"}', '{"productCostPerUnitKobo":"777002","note":"Paid"}')`,
      [world.tenantId, world.owner.userId, world.stationId],
    ),
  );
  const read = async (who: ApiClient, format: string) =>
    (await who.get(`/audit-log?action=delivery.cost${format}`)).text();
  for (const format of ['', '&format=csv']) {
    const seen = await read(manager, format);
    expect(seen).not.toMatch(/77700/);
    expect(seen).toMatch(/Paid/);
    expect(await read(owner, format)).toMatch(/777002/);
  }
});

it('ROLE-02 RPT-09 a storekeeper gets no link to a photo that shows money', async () => {
  const lodgement = randomUUID();
  await withClient(adminUrl, async (admin) => {
    for (const [docType, entity] of [
      ['lodgement_slip', 'lodgement'],
      ['dip_photo', 'dip'],
    ])
      await admin.query(
        `INSERT INTO documents (id, tenant_id, station_id, doc_type, entity_type, entity_id, object_path, content_type, size_bytes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'image/jpeg', 10, $8)`,
        [
          randomUUID(),
          world.tenantId,
          world.stationId,
          docType,
          entity,
          lodgement,
          `documents/${randomUUID()}.jpg`,
          world.owner.userId,
        ],
      );
    await admin.query(`UPDATE role_assignments SET revoked_at = now() WHERE membership_id = $1`, [
      world.attendant.membershipId,
    ]);
  });
  await owner.post(`/staff/${world.attendant.membershipId}/roles`, {
    role: 'storekeeper',
    stationId: world.stationId,
  });
  const links = async (who: ApiClient, docType: string) =>
    (
      (await (await who.get(`/documents?docType=${docType}&entityId=${lodgement}`)).json()) as {
        documents: unknown[];
      }
    ).documents.length;
  expect(await links(manager, 'lodgement_slip')).toBe(1);
  expect(await links(accountant, 'lodgement_slip')).toBe(0);
  expect(await links(accountant, 'dip_photo')).toBe(1);
});
