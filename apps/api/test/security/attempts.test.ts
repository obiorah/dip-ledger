// NFR-04: what somebody who wants in would try, done for real. The ids of others are in foreign-ids.test.ts, who is
// refused in refusals.test.ts. docs/SECURITY-REVIEW.md says where every other attempt is tested.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { hashPin } from '@dip-ledger/db';
import { csvCell } from '@dip-ledger/domain';
import { sha256 } from '../../src/auth/tokens.js';
import { MailService } from '../../src/mail/mail.service.js';
import { readRows, writeXlsx } from '../../src/setup/spreadsheet.js';
import { client, createWorld, deviceClient, signIn } from '../support/world.js';
import { bootDiscovered, servedRoutes } from './served.js';

let app: INestApplication;
let baseUrl: string;
const adminUrl = inject('testDatabase').adminUrl;
const sql = (text: string, values: unknown[]) =>
  withClient(adminUrl, (admin) => admin.query(text, values));

beforeAll(async () => {
  ({ app, baseUrl } = await bootDiscovered());
});
afterAll(() => app?.close());

it('NFR-04 ROLE-05 a role taken away counts for the next request of every open session', async () => {
  const world = await createWorld(adminUrl, { label: 'role-gone' });
  const { manager } = world;
  const open = [
    await signIn(baseUrl, manager.email, world.tenantId),
    await deviceClient(baseUrl, world, manager),
  ];
  const sees = () =>
    Promise.all(open.map(async (each) => (await each.get('/sync/attention')).status));
  expect(await sees()).toEqual([200, 200]);
  const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  const taken = await owner.post(
    `/staff/${manager.membershipId}/roles/${manager.assignmentIds[0]}/revoke`,
    {},
  );
  expect(taken.status).toBeLessThan(300);
  expect(await sees()).toEqual([403, 403]);
});

it('NFR-04 DEV-01 a device’s credential without a person’s PIN opens only what a phone needs while nobody is signed in', async () => {
  const world = await createWorld(adminUrl, { label: 'stolen-credential' });
  const thief = client(baseUrl);
  const headers = { 'x-device-credential': world.device.credential };
  const opened: string[] = [];
  for (const { route, method, path, access } of servedRoutes(app)) {
    if (access === 'public') continue;
    const body = method === 'GET' || method === 'DELETE' ? undefined : {};
    const url = path.replace(/:\w+/g, () => randomUUID());
    const { status } = await thief.request(method, url, body, headers);
    if (status !== 401) opened.push(route);
  }
  expect(opened).toEqual(['POST /sync/upload']);
  // The token a removed device was given earlier is worth nothing either.
  const phone = await deviceClient(baseUrl, world, world.attendant);
  expect((await phone.get('/me')).status).toBe(200);
  const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  expect((await owner.post(`/devices/${world.device.id}/revoke`, {})).status).toBeLessThan(300);
  expect((await phone.get('/me')).status).toBe(401);
});

it('NFR-04 PLT-05 guessing a PIN on several devices locks each after five, and a right PIN elsewhere clears none', async () => {
  const world = await createWorld(adminUrl, { label: 'pin-devices' });
  const credentials = [world.device.credential];
  for (const name of ['Second', 'Third']) {
    const [id, secret] = [randomUUID(), randomUUID()];
    await sql(
      'INSERT INTO devices (id, tenant_id, station_id, name, secret_hash) VALUES ($1, $2, $3, $4, $5)',
      [id, world.tenantId, world.stationId, name, sha256(secret)],
    );
    credentials.push(`${world.tenantId}.${id}.${secret}`);
  }
  const guess = async (credential: string, pin: string) =>
    (
      await client(baseUrl).request(
        'POST',
        '/device/sign-in',
        { staffNumber: world.attendant.staffNumber, pin },
        { 'x-device-credential': credential },
      )
    ).status;
  // Four on each, then the right PIN on the third: the others stay at four.
  for (const credential of credentials)
    for (let n = 0; n < 4; n++) expect(await guess(credential, '0000')).toBe(401);
  expect(await guess(credentials[2]!, world.attendant.pin)).toBe(200);
  expect(await guess(credentials[0]!, '0000')).toBe(423);
  expect(await guess(credentials[1]!, '0000')).toBe(423);
  expect(await guess(credentials[0]!, world.attendant.pin)).toBe(423);
  const { rows } = await sql(
    `SELECT device_id FROM audit_log WHERE tenant_id = $1 AND action = 'pin.locked'`,
    [world.tenantId],
  );
  expect(rows).toHaveLength(2);
  // Two people with the same PIN have different hashes: one that leaks says nothing about the other.
  expect(await hashPin('1357')).not.toBe(await hashPin('1357'));
});

const NASTY = ['=HYPERLINK("https://x.test","Pay")', '+1+1', '-1+1', '@SUM(A1)', '\t=1', '\r=1'];

it('NFR-04 text that a spreadsheet would run is text in every file we make', async () => {
  for (const text of NASTY) expect(csvCell(text)).toMatch(/^"?'/);
  const sheet = writeXlsx([
    { name: 'Items', rows: [['Name'], ...NASTY.map((text) => [text])], width: 9 },
  ]);
  expect(Buffer.from(sheet).includes('<f>')).toBe(false);
  expect(readRows(sheet).slice(1, 5)).toEqual(NASTY.slice(0, 4).map((text) => [text]));

  const world = await createWorld(adminUrl, { label: 'formulas' });
  const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  for (const receiptFooter of NASTY)
    expect((await owner.patch('/settings', { receiptFooter })).status).toBe(200);
  await sql(`UPDATE users SET name = $1 WHERE id = $2`, [NASTY[0], world.owner.userId]);
  const log = await (await owner.get('/audit-log?format=csv')).text();
  expect(log).toContain('HYPERLINK');
  // No cell starts with what starts a formula.
  expect(log).not.toMatch(/(^|,)"?[=+@\t]/m);
});

it('NFR-04 an email is plain text, so a name in it is never HTML', async () => {
  const world = await createWorld(adminUrl, { label: 'html-name' });
  const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  const { sent } = app.get(MailService);
  const before = sent.length;
  const email = `html-${world.tenantId.slice(0, 8)}@example.com`;
  const invited = await owner.post('/staff/invitations', {
    email,
    name: '<img src=x onerror=alert(1)>',
    roles: [{ role: 'mart_cashier', stationId: world.stationId }],
  });
  expect(invited.status).toBe(201);
  const message = sent.slice(before).find(({ to }: { to: string }) => to === email) as object;
  expect(Object.keys(message).sort()).toEqual(['subject', 'text', 'to']);
});
