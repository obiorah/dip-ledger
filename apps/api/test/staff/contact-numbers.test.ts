// ONB-01, ONB-03, ADM-02, NFR-08: numbers for calls and WhatsApp, who sees them, and the consent for offers.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { OwnNumbers, PlatformContactList } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { LEGAL_VERSIONS, MARKETING_WORDING } from '@dip-ledger/domain';
import type { MailMessage } from '../../src/mail/mail.service.js';
import { readRows } from '../../src/setup/spreadsheet.js';
import { newAdmin, type TestAdmin } from '../support/console.js';
import {
  bootApp,
  client,
  createWorld,
  deviceClient,
  PASSWORD,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';

const { adminUrl } = inject('testDatabase');
const PHONE = '+2348031234567';
const WHATSAPP = '+2348059876543';
const yes = { agreed: true, wording: MARKETING_WORDING };
const no = { agreed: false, wording: MARKETING_WORDING };

let app: INestApplication;
let baseUrl: string;
let mail: MailMessage[];
let admin: TestAdmin;
let world: World;
let owner: ApiClient;
let manager: ApiClient;

beforeAll(async () => {
  ({ app, baseUrl, mail } = await bootApp());
  admin = await newAdmin(app, baseUrl);
});
afterAll(() => app?.close());
beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
});

const rows = <T extends object>(text: string, values: unknown[]) =>
  withClient(adminUrl, async (pg) => (await pg.query<T>(text, values)).rows);
const json = async <T>(response: Response) => (await response.json()) as T;
const put = (api: ApiClient, path: string, body: object) => api.request('PUT', path, body);
const own = async (api: ApiClient) => json<OwnNumbers>(await api.get('/me/contact'));
const numbersOf = (userId: string) =>
  rows<{ phone: string | null; whatsapp: string | null }>(
    'SELECT phone, whatsapp FROM users WHERE id = $1',
    [userId],
  ).then(([row]) => row);
const answersOf = (userId: string) =>
  rows('SELECT agreed, wording FROM marketing_answers WHERE user_id = $1 ORDER BY seq', [userId]);
const contacts = async (filters: Record<string, string> = {}) =>
  (
    await json<PlatformContactList>(
      await admin.api.get(
        `/platform/contacts?${new URLSearchParams({ q: world.name, ...filters }).toString()}`,
      ),
    )
  ).contacts;

describe('ONB-01 the owner at sign-up', () => {
  const form = (email: string, over: object = {}) => ({
    name: 'Amaka Obi',
    email,
    phone: '0803 123 4567',
    password: 'a-long-password',
    businessName: 'Obi Fuels Ltd',
    stationCount: 2,
    accepted: LEGAL_VERSIONS,
    ...over,
  });
  const signUp = async (email: string, over: object) => {
    const web = client(baseUrl);
    const started = await web.post('/sign-up', form(email, over));
    expect(started.status).toBe(202);
    const { signUpId } = await json<{ signUpId: string }>(started);
    const code = /\b(\d{6})\b/.exec(mail.filter((m) => m.to === email).at(-1)!.text)![1]!;
    expect((await web.post('/sign-up/verify', { signUpId, code })).status).toBe(201);
    return (await rows<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]))[0]!.id;
  };
  const address = () => `new-${randomUUID().slice(0, 8)}@example.com`;

  it('ONB-01 keeps both numbers in one form, and the answer about offers with its words', async () => {
    const id = await signUp(address(), { whatsapp: '+234 805 987 6543', marketing: yes });
    expect(await numbersOf(id)).toEqual({ phone: PHONE, whatsapp: WHATSAPP });
    expect(await answersOf(id)).toEqual([yes]);
  });

  it('ONB-01 NFR-08 the box is not needed, and left alone it is a no', async () => {
    const id = await signUp(address(), { marketing: no });
    expect(await answersOf(id)).toEqual([no]);
    expect(await numbersOf(id)).toEqual({ phone: PHONE, whatsapp: null });
  });

  it('ONB-01 says which number it cannot read, and keeps nothing', async () => {
    const email = address();
    const refused = await client(baseUrl).post('/sign-up', form(email, { whatsapp: '0803 12' }));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ issues: [{ path: 'whatsapp' }] });
    expect(await rows('SELECT 1 FROM signups WHERE email = $1', [email])).toEqual([]);
  });

  it('PLT-08 someone with an account keeps their own number; an unread one is replaced', async () => {
    await rows(`UPDATE users SET phone = $2 WHERE id = $1`, [world.owner.userId, WHATSAPP]);
    await signUp(world.owner.email, {});
    expect((await numbersOf(world.owner.userId))?.phone).toBe(WHATSAPP);
    await rows(`UPDATE users SET phone = 'ask my son' WHERE id = $1`, [world.manager.userId]);
    await signUp(world.manager.email, {});
    expect((await numbersOf(world.manager.userId))?.phone).toBe(PHONE);
  });
});

describe('ONB-03 a station manager', () => {
  const invite = (body: object) =>
    owner.post('/staff/invitations', {
      name: 'Bola',
      roles: [{ role: 'station_manager', stationId: world.stationId }],
      ...body,
    });

  it('ONB-03 needs a number for calls and may have one for WhatsApp; other roles need none', async () => {
    const refused = await invite({});
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ issues: [{ path: 'phone' }] });
    expect((await invite({ phone: 'later' })).status).toBe(400);
    expect((await invite({ phone: '0803 123 4567' })).status).toBe(201);
    const attendant = { roles: [{ role: 'pump_attendant', stationId: world.stationId }] };
    expect((await invite(attendant)).status).toBe(201);
  });

  it('ONB-03 the numbers go to the person when they join, and not into the audit log or the list', async () => {
    const email = `bola-${randomUUID().slice(0, 8)}@example.com`;
    const sent = await invite({ email, phone: '0803 123 4567', whatsapp: '0805 987 6543' });
    expect(sent.status).toBe(201);
    expect(await (await owner.get('/staff/invitations')).text()).not.toContain('8031234567');
    const link = new URL(
      /https?:\/\/\S+/.exec(mail.filter((m) => m.to === email).at(-1)!.text)![0],
    );
    const accepted = await client(baseUrl).post('/invitations/accept', {
      tenantId: world.tenantId,
      token: link.searchParams.get('token'),
      password: PASSWORD,
    });
    expect(accepted.status).toBe(201);
    const [user] = await rows<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
    expect(await numbersOf(user!.id)).toEqual({ phone: PHONE, whatsapp: WHATSAPP });
    // The owner cannot answer for them.
    expect(await answersOf(user!.id)).toEqual([]);
    const kept = await rows<{ n: number }>(
      `SELECT (SELECT count(*) FROM invitations WHERE tenant_id = $1 AND phone IS NOT NULL)::int
            + (SELECT count(*) FROM audit_log WHERE tenant_id = $1 AND after::text LIKE '%8031234567%')::int AS n`,
      [world.tenantId],
    );
    expect(kept).toEqual([{ n: 0 }]);
  });

  it('ONB-03 a revoked invitation keeps no number', async () => {
    const { id } = await json<{ id: string }>(await invite({ phone: '0803 123 4567' }));
    expect((await owner.post(`/staff/invitations/${id}/revoke`)).status).toBe(204);
    expect(await rows('SELECT phone FROM invitations WHERE id = $1', [id])).toEqual([
      { phone: null },
    ]);
  });

  it('ONB-03 an owner sees and corrects their managers’ numbers; nobody else in the business does', async () => {
    const path = `/staff/${world.manager.membershipId}/contact`;
    const numbers = { phone: '0803 123 4567', whatsapp: null };
    expect((await put(owner, path, numbers)).status).toBe(204);
    const list = async (api: ApiClient) =>
      json<{ membershipId: string; numbers?: object; phone?: string }[]>(await api.get('/staff'));
    const seen = (await list(owner)).filter((person) => person.numbers);
    expect(seen).toEqual([
      expect.objectContaining({
        membershipId: world.manager.membershipId,
        numbers: { phone: PHONE, whatsapp: null },
      }),
    ]);
    expect(JSON.stringify(await list(manager))).not.toMatch(/8031234567|"numbers"/);
    expect((await put(manager, path, numbers)).status).toBe(403);
    for (const other of [world.owner, world.attendant])
      expect((await put(owner, `/staff/${other.membershipId}/contact`, numbers)).status).toBe(403);
    expect((await put(owner, path, { phone: null, whatsapp: null })).status).toBe(400);
    const audit = await rows<{ after: object }>(
      `SELECT after FROM audit_log WHERE tenant_id = $1 AND action = 'staff.numbers'`,
      [world.tenantId],
    );
    expect(audit).toEqual([{ after: { phone: 'changed', whatsapp: 'kept' } }]);
  });
});

describe('ONB-03 a person’s own numbers', () => {
  it('ONB-03 Home asks an owner or a manager for what is missing until they answer or put it away', async () => {
    expect(await own(owner)).toEqual({
      phone: null,
      whatsapp: null,
      marketing: null,
      ask: 'phone',
    });
    await rows(`UPDATE users SET phone = $2 WHERE id = $1`, [world.owner.userId, PHONE]);
    expect((await own(owner)).ask).toBe('whatsapp');
    expect((await owner.post('/me/contact/put-away')).status).toBe(204);
    expect((await own(owner)).ask).toBeNull();

    const saved = await put(manager, '/me/contact', {
      phone: '0803 123 4567',
      whatsapp: '0805 987 6543',
      marketing: no,
    });
    expect(await saved.json()).toMatchObject({
      phone: PHONE,
      whatsapp: WHATSAPP,
      marketing: { agreed: false },
      ask: null,
    });
  });

  it('NFR-08 each answer about offers is a new row, and the newest counts', async () => {
    const save = (marketing: object) =>
      put(manager, '/me/contact', { phone: PHONE, whatsapp: null, marketing });
    await save(yes);
    expect((await own(manager)).marketing?.agreed).toBe(true);
    await save(no);
    expect((await own(manager)).marketing?.agreed).toBe(false);
    expect(await answersOf(world.manager.userId)).toEqual([yes, no]);
    expect((await save({ agreed: true, wording: 'Other words' })).status).toBe(409);
    await expect(
      rows('UPDATE marketing_answers SET agreed = true WHERE user_id = $1', [world.manager.userId]),
    ).rejects.toThrow();
  });

  it('ONB-03 a manager cannot empty the number for calls; an attendant on a station phone gets none at all', async () => {
    const empty = { phone: null, whatsapp: null };
    expect((await put(manager, '/me/contact', empty)).status).toBe(400);
    const attendant = await deviceClient(baseUrl, world, world.attendant);
    expect((await attendant.get('/me/contact')).status).toBe(403);
    expect((await put(attendant, '/me/contact', empty)).status).toBe(403);
    expect(await (await attendant.get('/me')).text()).not.toMatch(/phone|whatsapp/);
  });
});

describe('ADM-02 the console’s contacts', () => {
  beforeEach(async () => {
    await put(owner, '/me/contact', { phone: PHONE, whatsapp: WHATSAPP, marketing: yes });
    await put(manager, '/me/contact', { phone: WHATSAPP, whatsapp: null });
  });

  it('ADM-02 ADM-03 lists the owner and the managers by station, with both numbers', async () => {
    const list = await contacts();
    expect(list).toEqual([
      expect.objectContaining({
        name: world.owner.name,
        roles: ['owner'],
        phone: PHONE,
        whatsapp: WHATSAPP,
        offers: 'yes',
      }),
      expect.objectContaining({
        name: world.manager.name,
        roles: ['station_manager'],
        phone: WHATSAPP,
        whatsapp: null,
        offers: 'unanswered',
      }),
    ]);
    expect(list[1]!.stations).toHaveLength(1);
  });

  it('ADM-02 each filter fits and misses', async () => {
    const count = async (filters: Record<string, string>) => (await contacts(filters)).length;
    expect(await count({ role: 'station_manager' })).toBe(1);
    expect(await count({ offers: 'yes' })).toBe(1);
    expect(await count({ offers: 'no' })).toBe(0);
    expect(await count({ plan: 'growth' })).toBe(2);
    expect(await count({ plan: 'starter' })).toBe(0);
    expect((await count({ pays: 'paying' })) + (await count({ pays: 'trial' }))).toBe(2);
  });

  it('ADM-02 someone removed from the business leaves the contacts', async () => {
    expect((await owner.post(`/staff/${world.manager.membershipId}/deactivate`)).status).toBe(204);
    expect((await contacts()).map(({ name }) => name)).toEqual([world.owner.name]);
  });

  it('NFR-08 a file for marketing holds only those who said yes, and the log holds no number', async () => {
    const file = async (body: object) => {
      const answer = await admin.api.post('/platform/contacts/export', { q: world.name, ...body });
      expect(answer.status).toBe(201);
      return readRows(new Uint8Array(await answer.arrayBuffer()));
    };
    const marketing = await file({ purpose: 'marketing', format: 'csv' });
    expect(marketing).toHaveLength(2);
    expect(marketing[1]).toContain(world.owner.name);
    expect(marketing[1]).toContain('0803 123 4567');
    expect(await file({ purpose: 'support', format: 'xlsx' })).toHaveLength(3);
    expect((await admin.api.post('/platform/contacts/export', { format: 'csv' })).status).toBe(400);
    const log = await rows<{ after: object }>(
      `SELECT after FROM platform_admin_log WHERE action = 'contacts.exported' AND after->>'q' = $1 ORDER BY seq`,
      [world.name],
    );
    expect(log.map(({ after }) => after)).toEqual([
      { purpose: 'marketing', format: 'csv', lines: 1, q: world.name },
      { purpose: 'support', format: 'xlsx', lines: 2, q: world.name },
    ]);
  });
});
