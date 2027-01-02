// PLT-04 invitations, PLT-09 assignments, PLT-10 deactivation and reactivation, ROLE-01/02/04/05 roles and permissions.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import type { MailMessage } from '../../src/mail/mail.service.js';
import {
  bootApp,
  client,
  createWorld,
  deviceClient,
  deviceSignIn,
  PASSWORD,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let mail: MailMessage[];
let adminUrl: string;

beforeAll(async () => {
  ({ app, baseUrl, mail } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});

afterAll(() => app?.close());

async function setup(label: string): Promise<{ world: World; owner: ApiClient }> {
  const world = await createWorld(adminUrl, { label });
  return { world, owner: await signIn(baseUrl, world.owner.email, world.tenantId) };
}

describe('PLT-04 invitations', () => {
  it('PLT-04 invites by email with a link that signs the person up and joins them', async () => {
    const { world, owner } = await setup('invite-email');
    const email = `new-${world.tenantId.slice(0, 8)}@example.com`;
    const response = await owner.post('/staff/invitations', {
      email,
      name: 'New Cashier',
      roles: [{ role: 'mart_cashier', stationId: world.stationId }],
    });
    expect(response.status).toBe(201);
    const created = await response.json();
    expect(created.code).toBeUndefined();
    const days = (Date.parse(created.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);

    const message = mail.filter((m) => m.to === email).at(-1);
    const link = new URL(/https?:\/\/\S+/.exec(message?.text ?? '')![0]);
    expect(link.searchParams.get('tenant')).toBe(world.tenantId);
    const token = link.searchParams.get('token')!;

    const noPassword = await client(baseUrl).post('/invitations/accept', {
      tenantId: world.tenantId,
      token,
    });
    expect(noPassword.status).toBe(400);
    const accepted = await client(baseUrl).post('/invitations/accept', {
      tenantId: world.tenantId,
      token,
      password: PASSWORD,
    });
    expect(accepted.status).toBe(201);

    const invitee = await signIn(baseUrl, email, world.tenantId);
    const me = await (await invitee.get('/me')).json();
    expect(me.roles).toEqual([
      expect.objectContaining({ role: 'mart_cashier', stationId: world.stationId }),
    ]);
    // A used link can't be used again.
    const again = await client(baseUrl).post('/invitations/accept', {
      tenantId: world.tenantId,
      token,
      password: PASSWORD,
    });
    expect(again.status).toBe(404);
  });

  it('PLT-04 invites staff without email by an 8-character code redeemed on a registered device', async () => {
    const { world, owner } = await setup('invite-code');
    const response = await owner.post('/staff/invitations', {
      name: 'New Attendant',
      roles: [{ role: 'pump_attendant', stationId: world.stationId }],
    });
    expect(response.status).toBe(201);
    const { code } = await response.json();
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);

    // Without a registered device the code is useless.
    const noDevice = await client(baseUrl).post('/invitations/redeem-code', { code, pin: '4826' });
    expect(noDevice.status).toBe(401);

    const redeemed = await client(baseUrl).request(
      'POST',
      '/invitations/redeem-code',
      { code: `${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`, pin: '4826' },
      { 'x-device-credential': world.device.credential },
    );
    expect(redeemed.status).toBe(201);
    // It works once: scanned or typed again, by anybody, it is over.
    const again = await client(baseUrl).request(
      'POST',
      '/invitations/redeem-code',
      { code, pin: '4826' },
      { 'x-device-credential': world.device.credential },
    );
    expect(again.status).toBe(404);
    const session = await redeemed.json();
    expect(session.staffNumber).toMatch(/^\d{4}$/);
    const api = client(baseUrl, { bearer: session.token });
    const me = await (await api.get('/me')).json();
    expect(me.user.email).toBeNull();
    expect(me.roles).toEqual([
      expect.objectContaining({ role: 'pump_attendant', stationId: world.stationId }),
    ]);
  });

  it('PLT-04 NFR-04 invites one address five times an hour, whoever asks, and by a name without a link', async () => {
    const both = [await setup('invite-much'), await setup('invite-more')];
    const invite = async ({ world, owner }: (typeof both)[number], email: string, name = 'Ada') =>
      (
        await owner.post('/staff/invitations', {
          email,
          name,
          roles: [{ role: 'mart_cashier', stationId: world.stationId }],
        })
      ).status;
    const email = `much-${both[0]!.world.tenantId.slice(0, 8)}@example.com`;
    const answers: number[] = [];
    for (let n = 0; n < 7; n++) answers.push(await invite(both[n % 2]!, email));
    expect(answers).toEqual([201, 201, 201, 201, 201, 429, 429]);
    expect(mail.filter(({ to }) => to === email)).toHaveLength(5);
    expect(await invite(both[0]!, `x-${email}`, 'Win at https://win.test')).toBe(400);
  });

  it('PLT-04 an expired invitation cannot be used', async () => {
    const { world } = await setup('invite-expired');
    await withClient(adminUrl, (admin) =>
      admin.query(
        `UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE tenant_id = $1`,
        [world.tenantId],
      ),
    );
    const accept = await client(baseUrl).post('/invitations/accept', {
      tenantId: world.tenantId,
      token: world.invitation.token,
      password: PASSWORD,
    });
    expect(accept.status).toBe(404);
    const redeem = await client(baseUrl).request(
      'POST',
      '/invitations/redeem-code',
      { code: world.invitation.code, pin: '4826' },
      { 'x-device-credential': world.device.credential },
    );
    expect(redeem.status).toBe(404);
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const list = (await (await owner.get('/staff/invitations')).json()) as {
      id: string;
      status: string;
    }[];
    expect(list.find((i) => i.id === world.invitation.id)?.status).toBe('expired');
  });

  it('PLT-04 NFR-04 a code used twice at the same moment lets one person in', async () => {
    const { world } = await setup('invite-twice');
    const answers = await Promise.all(
      Array.from({ length: 5 }, () =>
        client(baseUrl).request(
          'POST',
          '/invitations/redeem-code',
          { code: world.invitation.code, pin: '4826' },
          { 'x-device-credential': world.device.credential },
        ),
      ),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([
      expect.toBeOneOf([200, 201]),
      404,
      404,
      404,
      404,
    ]);
  });

  it('PLT-04 a revoked invitation cannot be used', async () => {
    const { world, owner } = await setup('invite-revoke');
    expect((await owner.post(`/staff/invitations/${world.invitation.id}/revoke`)).status).toBe(204);
    const redeem = await client(baseUrl).request(
      'POST',
      '/invitations/redeem-code',
      { code: world.invitation.code, pin: '4826' },
      { 'x-device-credential': world.device.credential },
    );
    expect(redeem.status).toBe(404);
    expect((await owner.post(`/staff/invitations/${world.invitation.id}/revoke`)).status).toBe(409);
  });
});

describe('PLT-09 ROLE-01 role assignments', () => {
  it('PLT-09 ROLE-01 gives one person different roles at different stations', async () => {
    const { world, owner } = await setup('assign');
    const response = await owner.post(`/staff/${world.attendant.membershipId}/roles`, {
      role: 'mart_cashier',
      stationId: world.otherStationId,
    });
    expect(response.status).toBe(201);
    const staff = (await (await owner.get('/staff')).json()) as {
      membershipId: string;
      roles: unknown[];
    }[];
    const attendant = staff.find((person) => person.membershipId === world.attendant.membershipId);
    expect(attendant?.roles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'pump_attendant', stationId: world.stationId }),
        expect.objectContaining({ role: 'mart_cashier', stationId: world.otherStationId }),
      ]),
    );
  });

  it('PLT-09 rejects a station role without a station and an owner role at one station', async () => {
    const { world, owner } = await setup('assign-bad');
    const noStation = await owner.post(`/staff/${world.attendant.membershipId}/roles`, {
      role: 'pump_attendant',
      stationId: null,
    });
    expect(noStation.status).toBe(400);
    const ownerAtStation = await owner.post(`/staff/${world.attendant.membershipId}/roles`, {
      role: 'owner',
      stationId: world.stationId,
    });
    expect(ownerAtStation.status).toBe(400);
  });
});

describe('ROLE-02 permissions are checked on the server', () => {
  it('ROLE-02 an attendant cannot manage staff, settings or the audit log', async () => {
    const world = await createWorld(adminUrl, { label: 'role02' });
    const attendant = await signIn(baseUrl, world.attendant.email, world.tenantId);
    for (const response of [
      await attendant.get('/staff'),
      await attendant.post('/staff/invitations', {
        name: 'X',
        roles: [{ role: 'owner', stationId: null }],
      }),
      await attendant.post(`/staff/${world.manager.membershipId}/deactivate`),
      await attendant.patch('/settings', { receiptFooter: 'x' }),
      await attendant.get('/audit-log'),
    ]) {
      expect(response.status).toBe(403);
      expect(await response.text()).toContain('PERMISSION_DENIED');
    }
  });

  it('ROLE-02 a station manager manages only staff at their own station', async () => {
    const world = await createWorld(adminUrl, { label: 'role02-manager' });
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    // At their own station: may invite an attendant.
    const own = await manager.post('/staff/invitations', {
      name: 'Own station',
      roles: [{ role: 'pump_attendant', stationId: world.stationId }],
    });
    expect(own.status).toBe(201);
    // Not at the other station, and never a company-wide or owner role.
    for (const role of [
      { role: 'pump_attendant', stationId: world.otherStationId },
      { role: 'owner', stationId: null },
    ]) {
      const response = await manager.post('/staff/invitations', {
        name: 'Not allowed',
        roles: [role],
      });
      expect(response.status, JSON.stringify(role)).toBe(403);
    }
    // May not touch the owner.
    expect((await manager.post(`/staff/${world.owner.membershipId}/deactivate`)).status).toBe(403);
  });
});

describe('ROLE-04 the last owner', () => {
  it('ROLE-04 the last owner cannot be deactivated or lose the Owner role', async () => {
    const { world, owner } = await setup('role04');
    const deactivate = await owner.post(`/staff/${world.owner.membershipId}/deactivate`);
    expect(deactivate.status).toBe(403);
    expect(await deactivate.text()).toContain('LAST_OWNER');
    const revoke = await owner.post(
      `/staff/${world.owner.membershipId}/roles/${world.owner.assignmentIds[0]}/revoke`,
    );
    expect(revoke.status).toBe(403);
    expect(await revoke.text()).toContain('LAST_OWNER');

    // With a second owner, the first may step down.
    expect(
      (
        await owner.post(`/staff/${world.manager.membershipId}/roles`, {
          role: 'owner',
          stationId: null,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await owner.post(
          `/staff/${world.owner.membershipId}/roles/${world.owner.assignmentIds[0]}/revoke`,
        )
      ).status,
    ).toBe(204);
  });
});

describe('PLT-10 ROLE-05 deactivation and permission changes', () => {
  it('PLT-10 deactivating ends web and device sessions at once and keeps history', async () => {
    const { world, owner } = await setup('deactivate');
    const web = await signIn(baseUrl, world.attendant.email, world.tenantId);
    const device = await deviceClient(baseUrl, world, world.attendant);
    expect((await web.get('/me')).status).toBe(200);
    expect((await device.get('/me')).status).toBe(200);

    expect(
      (await owner.post(`/staff/${world.attendant.membershipId}/deactivate`, { reason: 'Left' }))
        .status,
    ).toBe(204);

    expect((await web.get('/settings')).status).toBeGreaterThanOrEqual(401);
    expect((await device.get('/settings')).status).toBe(401);
    const response = await device.get('/me');
    expect(response.status).toBe(401);

    // They can no longer sign in on the device either.
    const again = await client(baseUrl).request(
      'POST',
      '/device/sign-in',
      { staffNumber: world.attendant.staffNumber, pin: world.attendant.pin },
      { 'x-device-credential': world.device.credential },
    );
    expect(again.status).toBe(401);

    // History stays: the membership and its roles are still there, marked deactivated.
    const kept = await withClient(adminUrl, async (admin) => {
      const result = await admin.query<{ deactivated_at: Date | null; roles: number }>(
        `SELECT m.deactivated_at, (SELECT count(*)::int FROM role_assignments r WHERE r.membership_id = m.id) AS roles
         FROM memberships m WHERE m.id = $1`,
        [world.attendant.membershipId],
      );
      return result.rows[0];
    });
    expect(kept?.deactivated_at).not.toBeNull();
    expect(kept?.roles).toBe(1);
  });

  it('ROLE-05 a permission change applies to the next request without signing in again', async () => {
    const { world, owner } = await setup('role05');
    const attendant = await signIn(baseUrl, world.attendant.email, world.tenantId);
    expect((await attendant.get('/staff')).status).toBe(403);

    const granted = await owner.post(`/staff/${world.attendant.membershipId}/roles`, {
      role: 'station_manager',
      stationId: world.stationId,
    });
    expect(granted.status).toBe(201);
    const { id } = await granted.json();
    expect((await attendant.get('/staff')).status).toBe(200);

    expect(
      (await owner.post(`/staff/${world.attendant.membershipId}/roles/${id}/revoke`)).status,
    ).toBe(204);
    expect((await attendant.get('/staff')).status).toBe(403);
  });
});

describe('PLT-10 reactivation', () => {
  async function deactivate(owner: ApiClient, world: World): Promise<void> {
    expect(
      (await owner.post(`/staff/${world.attendant.membershipId}/deactivate`, { reason: 'Left' }))
        .status,
    ).toBe(204);
  }

  it('PLT-10 a returning person is reactivated, not re-invited, with their roles', async () => {
    const { world, owner } = await setup('reactivate');
    await deactivate(owner, world);

    const response = await owner.post(`/staff/${world.attendant.membershipId}/reactivate`, {
      reason: 'Came back',
    });
    expect(response.status).toBe(204);

    // Same account and roles: they sign in on the web and the device as before.
    const web = await signIn(baseUrl, world.attendant.email, world.tenantId);
    expect((await web.get('/me')).status).toBe(200);
    const device = await client(baseUrl).request(
      'POST',
      '/device/sign-in',
      { staffNumber: world.attendant.staffNumber, pin: world.attendant.pin },
      { 'x-device-credential': world.device.credential },
    );
    expect(device.status).toBe(200);
    expect((await device.json()).mustChangePin).toBe(true);

    const listed = await (await owner.get('/staff')).json();
    const person = listed.find(
      (p: { membershipId: string }) => p.membershipId === world.attendant.membershipId,
    );
    expect(person.deactivatedAt).toBeNull();
    expect(person.roles).toHaveLength(1);
  });

  it('PLT-10 PLT-06 a reactivated person must choose a new PIN before doing anything else', async () => {
    const { world, owner } = await setup('reactivate-pin');
    await deactivate(owner, world);
    expect((await owner.post(`/staff/${world.attendant.membershipId}/reactivate`)).status).toBe(
      204,
    );

    const response = await deviceSignIn(baseUrl, world, world.attendant);
    expect(response.status).toBe(200);
    const session = await response.json();
    expect(session.mustChangePin).toBe(true);
    const api = client(baseUrl, { bearer: session.token });
    const blocked = await api.get('/settings');
    expect(blocked.status).toBe(403);
    expect(await blocked.text()).toContain('PIN_CHANGE_REQUIRED');

    expect(
      (
        await api.post('/device/change-pin', {
          currentPin: world.attendant.pin,
          newPin: '4826',
        })
      ).status,
    ).toBe(204);
    expect((await api.get('/settings')).status).toBe(200);
    expect((await deviceSignIn(baseUrl, world, world.attendant, '4826')).status).toBe(200);
  });

  it('PLT-10 PLT-11 reactivation is audited in the same transaction', async () => {
    const { world, owner } = await setup('reactivate-audit');
    await deactivate(owner, world);
    await owner.post(`/staff/${world.attendant.membershipId}/reactivate`, { reason: 'Came back' });
    const entry = await withClient(adminUrl, async (admin) => {
      const result = await admin.query<{
        user_id: string;
        before: unknown;
        after: unknown;
        reason: string;
      }>(
        `SELECT user_id, before, after, reason FROM audit_log
          WHERE tenant_id = $1 AND action = 'staff.reactivate' AND entity_id = $2`,
        [world.tenantId, world.attendant.membershipId],
      );
      return result.rows;
    });
    expect(entry).toEqual([
      {
        user_id: world.owner.userId,
        before: { deactivated: true },
        after: { deactivated: false },
        reason: 'Came back',
      },
    ]);
  });

  it('PLT-11 giving and taking a role are audited, with who did it and the role', async () => {
    const { world, owner } = await setup('role-audit');
    const given = await owner.post(`/staff/${world.attendant.membershipId}/roles`, {
      role: 'mart_cashier',
      stationId: world.stationId,
    });
    const { id } = await given.json();
    await owner.post(`/staff/${world.attendant.membershipId}/roles/${id}/revoke`);
    const entries = await withClient(adminUrl, async (admin) => {
      const result = await admin.query(
        `SELECT action, user_id, station_id, before, after FROM audit_log
          WHERE tenant_id = $1 AND action LIKE 'role.%' ORDER BY seq`,
        [world.tenantId],
      );
      return result.rows;
    });
    const role = expect.objectContaining({ role: 'mart_cashier', stationId: world.stationId });
    const common = { user_id: world.owner.userId, station_id: world.stationId };
    expect(entries).toEqual([
      { ...common, action: 'role.assign', before: null, after: role },
      { ...common, action: 'role.revoke', before: role, after: null },
    ]);
  });

  it('PLT-10 reactivating someone who is active is refused', async () => {
    const { world, owner } = await setup('reactivate-active');
    const response = await owner.post(`/staff/${world.attendant.membershipId}/reactivate`);
    expect(response.status).toBe(409);
  });

  it('ROLE-02 reactivation needs staff.edit, checked on the server', async () => {
    const { world, owner } = await setup('reactivate-perm');
    expect((await owner.post(`/staff/${world.manager.membershipId}/deactivate`)).status).toBe(204);
    const attendant = await signIn(baseUrl, world.attendant.email, world.tenantId);
    const response = await attendant.post(`/staff/${world.manager.membershipId}/reactivate`);
    expect(response.status).toBe(403);
  });

  it('BIL-12 reactivation is refused when the plan has no room for another user', async () => {
    const { world, owner } = await setup('reactivate-limit');
    await deactivate(owner, world);
    // Fill the Starter allowance (15 per station × 2 stations = 30) with pending invitations.
    await withClient(adminUrl, (admin) =>
      admin.query(
        `UPDATE subscriptions SET plan_version_id = '00000000-0000-4000-8000-000000000101' WHERE tenant_id = $1`,
        [world.tenantId],
      ),
    );
    let response = await owner.post('/staff/invitations', {
      name: 'Filler',
      roles: [{ role: 'pump_attendant', stationId: world.stationId }],
    });
    while (response.status === 201) {
      response = await owner.post('/staff/invitations', {
        name: 'Filler',
        roles: [{ role: 'pump_attendant', stationId: world.stationId }],
      });
    }
    expect(await response.text()).toContain('PLAN_LIMIT_REACHED');

    const refused = await owner.post(`/staff/${world.attendant.membershipId}/reactivate`);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('PLAN_LIMIT_REACHED');
  });
});
