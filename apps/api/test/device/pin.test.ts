// PLT-05 PIN sign-in on a registered device, PLT-06 PIN reset, PLT-07 the device's idle timeout.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { NotificationInbox } from '@dip-ledger/contracts';
import { hashPin } from '@dip-ledger/db';
import { withClient } from '@dip-ledger/db/testing';
import {
  bootApp,
  client,
  createWorld,
  deviceClient,
  deviceSignIn,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});

afterAll(() => app?.close());

function withCredential(world: World, credential: string, body: unknown) {
  return client(baseUrl).request('POST', '/device/sign-in', body, {
    'x-device-credential': credential,
  });
}

describe('PLT-05 staff number and PIN on a registered device', () => {
  it('PLT-05 signs an attendant in with staff number and PIN', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-ok' });
    const response = await deviceSignIn(baseUrl, world, world.attendant);
    expect(response.status).toBe(200);
    const session = await response.json();
    expect(session).toMatchObject({
      staffNumber: '0003',
      name: world.attendant.name,
      mustChangePin: false,
    });
    const me = await (await client(baseUrl, { bearer: session.token }).get('/me')).json();
    expect(me.deviceId).toBe(world.device.id);
    expect(me.activeTenantId).toBe(world.tenantId);
  });

  it('PLT-05 refuses an unregistered device, a wrong secret and a revoked device', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-device' });
    const body = { staffNumber: world.attendant.staffNumber, pin: world.attendant.pin };
    expect((await client(baseUrl).post('/device/sign-in', body)).status).toBe(401);
    expect(
      (await withCredential(world, `${world.tenantId}.${world.device.id}.not-the-secret`, body))
        .status,
    ).toBe(401);
    await withClient(adminUrl, (admin) =>
      admin.query('UPDATE devices SET revoked_at = now() WHERE id = $1', [world.device.id]),
    );
    expect((await withCredential(world, world.device.credential, body)).status).toBe(401);
  });

  it('PLT-05 stores PINs hashed, never as entered', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-hash' });
    const stored = await withClient(adminUrl, async (admin) => {
      const result = await admin.query<{ pin_hash: string }>(
        'SELECT pin_hash FROM staff_pins WHERE membership_id = $1',
        [world.attendant.membershipId],
      );
      return result.rows[0]!.pin_hash;
    });
    expect(stored).not.toContain(world.attendant.pin);
    expect(stored).toMatch(/^scrypt\$/);
  });

  it('PLT-05 locks the person on that device after 5 wrong PINs until a manager unlocks them', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-lock' });
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect((await deviceSignIn(baseUrl, world, world.attendant, '0000')).status).toBe(401);
    }
    const fifth = await deviceSignIn(baseUrl, world, world.attendant, '0000');
    expect(fifth.status).toBe(423);
    // The right PIN is refused while locked.
    const locked = await deviceSignIn(baseUrl, world, world.attendant);
    expect(locked.status).toBe(423);
    expect(await locked.text()).toContain('PIN_LOCKED');
    // Others on the same device are not affected.
    expect((await deviceSignIn(baseUrl, world, world.manager)).status).toBe(200);

    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const unlock = await manager.post(`/staff/${world.attendant.membershipId}/pin/unlock`, {
      deviceId: world.device.id,
    });
    expect(unlock.status).toBe(204);
    expect((await deviceSignIn(baseUrl, world, world.attendant)).status).toBe(200);
  });

  it('PLT-05 NFR-04 counts wrong PINs sent at the same moment one by one', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-together' });
    const answers = await Promise.all(
      Array.from({ length: 12 }, () => deviceSignIn(baseUrl, world, world.attendant, '0000')),
    );
    const count = (status: number) => answers.filter((each) => each.status === status).length;
    expect([count(401), count(423)]).toEqual([4, 8]);
    expect((await deviceSignIn(baseUrl, world, world.attendant)).status).toBe(423);
  });

  it('PLT-06 NFR-04 a wrong present PIN counts when somebody changes it too', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-change-count' });
    const phone = await deviceClient(baseUrl, world, world.attendant);
    const change = async () =>
      (await phone.post('/device/change-pin', { currentPin: '0000', newPin: '8642' })).status;
    const answers: number[] = [];
    for (let attempt = 1; attempt <= 6; attempt++) answers.push(await change());
    expect(answers).toEqual([401, 401, 401, 401, 423, 423]);
    expect((await deviceSignIn(baseUrl, world, world.attendant)).status).toBe(423);
  });

  it('PLT-05 DEV-07 wrong PINs typed while the device was offline count towards the five', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-offline' });
    const attempt = (pin: string, failedOffline?: number) =>
      withCredential(world, world.device.credential, {
        staffNumber: world.attendant.staffNumber,
        pin,
        failedOffline,
      });
    // Three offline and one here: the fifth locks.
    expect((await attempt('0000', 3)).status).toBe(401);
    expect((await attempt('0000')).status).toBe(423);

    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const unlock = () =>
      manager.post(`/staff/${world.attendant.membershipId}/pin/unlock`, {
        deviceId: world.device.id,
      });
    expect((await unlock()).status).toBe(204);
    // Five offline lock the person even when the PIN is right this time.
    expect((await attempt(world.attendant.pin, 5)).status).toBe(423);
    const reasons = await withClient(adminUrl, (admin) =>
      admin.query<{ reason: string }>(
        `SELECT reason FROM audit_log WHERE tenant_id = $1 AND action = 'pin.locked' ORDER BY seq`,
        [world.tenantId],
      ),
    );
    expect(reasons.rows.map((row) => row.reason)).toEqual([
      '5 wrong PINs',
      '5 wrong PINs, the last while the device was offline',
    ]);
    expect((await unlock()).status).toBe(204);
    // Fewer than five and the right PIN: signed in, and the count starts again.
    expect((await attempt(world.attendant.pin, 4)).status).toBe(200);
    expect((await attempt('0000')).status).toBe(401);
    expect((await attempt(world.attendant.pin, -1)).status).toBe(400);
  });

  it('PLT-05 a person with no role at the device station cannot sign in there', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-station' });
    await withClient(adminUrl, (admin) =>
      admin.query('UPDATE devices SET station_id = $1 WHERE id = $2', [
        world.otherStationId,
        world.device.id,
      ]),
    );
    const response = await deviceSignIn(baseUrl, world, world.attendant);
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('NOT_AT_STATION');
    // Company-wide roles can sign in at any station.
    expect((await deviceSignIn(baseUrl, world, world.owner)).status).toBe(200);
  });

  it('PLT-05 a device session ends 12 hours after the PIN sign-in, and using it does not extend it', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-12h' });
    const signedInAt = Date.now();
    const session = await (await deviceSignIn(baseUrl, world, world.attendant)).json();
    const twelveHours = 12 * 60 * 60 * 1000;
    expect(Date.parse(session.expiresAt) - signedInAt).toBeGreaterThan(twelveHours - 60_000);
    expect(Date.parse(session.expiresAt) - signedInAt).toBeLessThanOrEqual(twelveHours + 60_000);

    const ends = async () =>
      withClient(adminUrl, async (admin) => {
        const { rows } = await admin.query<{ expires_at: Date }>(
          'SELECT expires_at FROM sessions WHERE token = $1',
          [session.token],
        );
        return rows[0]!.expires_at.getTime();
      });
    const end = await ends();
    expect(end).toBe(Date.parse(session.expiresAt));
    // Better Auth refreshes a session it reads; for a device session the end must stay where it is.
    const api = client(baseUrl, { bearer: session.token });
    for (let i = 0; i < 3; i++) expect((await api.get('/me')).status).toBe(200);
    expect(await ends()).toBe(end);
    // Not by a direct write either: the end of a device session never moves later.
    await withClient(adminUrl, (admin) =>
      admin.query(
        "UPDATE sessions SET expires_at = expires_at + interval '7 days' WHERE token = $1",
        [session.token],
      ),
    );
    expect(await ends()).toBe(end);

    // Twelve hours later the session is over; the next PIN sign-in starts a new one.
    await withClient(adminUrl, (admin) =>
      admin.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token = $1", [
        session.token,
      ]),
    );
    expect((await api.get('/me')).status).toBe(401);
    const next = await (await deviceSignIn(baseUrl, world, world.attendant)).json();
    expect((await client(baseUrl, { bearer: next.token }).get('/me')).status).toBe(200);
  });

  it('DEV-07 a sign-in tells the device the server time, 12 hours before the session ends', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-server-time' });
    const before = Date.now();
    const session = await (await deviceSignIn(baseUrl, world, world.attendant)).json();
    const serverTime = Date.parse(session.serverTime);
    expect(serverTime).toBeGreaterThanOrEqual(before - 1_000);
    expect(serverTime).toBeLessThanOrEqual(Date.now() + 1_000);
    expect(Date.parse(session.expiresAt) - serverTime).toBe(12 * 60 * 60 * 1000);
  });

  it('PLT-05 web sessions still refresh as they are used', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-web-refresh' });
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const end = () =>
      withClient(adminUrl, async (admin) => {
        const { rows } = await admin.query<{ expires_at: Date }>(
          'SELECT expires_at FROM sessions WHERE user_id = $1 AND device_id IS NULL',
          [world.manager.userId],
        );
        return rows[0]!.expires_at.getTime();
      });
    await withClient(adminUrl, (admin) =>
      admin.query(
        "UPDATE sessions SET expires_at = now() + interval '2 days' WHERE user_id = $1 AND device_id IS NULL",
        [world.manager.userId],
      ),
    );
    expect((await manager.get('/me')).status).toBe(200);
    expect((await end()) - Date.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
  });
});

describe('PLT-06 PIN reset', () => {
  it('PLT-06 a manager resets a PIN and the person must change it at next sign-in', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-reset' });
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const reset = await manager.post(`/staff/${world.attendant.membershipId}/pin/reset`, {
      temporaryPin: '9182',
    });
    expect(reset.status).toBe(204);

    expect((await deviceSignIn(baseUrl, world, world.attendant)).status).toBe(401);
    const response = await deviceSignIn(baseUrl, world, world.attendant, '9182');
    expect(response.status).toBe(200);
    const session = await response.json();
    expect(session.mustChangePin).toBe(true);

    const api = client(baseUrl, { bearer: session.token });
    const blocked = await api.get('/settings');
    expect(blocked.status).toBe(403);
    expect(await blocked.text()).toContain('PIN_CHANGE_REQUIRED');

    expect(
      (await api.post('/device/change-pin', { currentPin: '0000', newPin: '5298' })).status,
    ).toBe(401);
    expect(
      (await api.post('/device/change-pin', { currentPin: '9182', newPin: '5298' })).status,
    ).toBe(204);
    expect((await api.get('/settings')).status).toBe(200);
    expect((await deviceSignIn(baseUrl, world, world.attendant, '5298')).status).toBe(200);
  });

  it('PLT-06 a manager cannot reset the PIN of someone outside their station', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-reset-scope' });
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const response = await manager.post(`/staff/${world.owner.membershipId}/pin/reset`, {
      temporaryPin: '9182',
    });
    expect(response.status).toBe(403);
  });

  it("PLT-06 only an owner resets a manager's PIN, and the person is told", async () => {
    const world = await createWorld(adminUrl, { label: 'pin-reset-manager' });
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const reset = (who: ApiClient) =>
      who.post(`/staff/${world.manager.membershipId}/pin/reset`, { temporaryPin: '9182' });
    const refused = await reset(manager);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('OWNER_ONLY');
    expect((await reset(owner)).status).toBe(204);

    const { items } = (await (await manager.get('/notifications')).json()) as NotificationInbox;
    const told = items.filter((item) => item.type === 'security_notice');
    expect(told).toHaveLength(1);
    expect(told[0]!.title).toBe('Your PIN was reset');
    expect(told[0]!.body).not.toContain(world.owner.name);
    expect(told[0]!.detail).toContain(world.owner.name);
    const audited = await withClient(adminUrl, (admin) =>
      admin.query(`SELECT user_id FROM audit_log WHERE tenant_id = $1 AND action = 'pin.reset'`, [
        world.tenantId,
      ]),
    );
    expect(audited.rows).toEqual([{ user_id: world.owner.userId }]);

    // Somebody who was a manager until today is still the owner's to reset.
    await withClient(adminUrl, (admin) =>
      admin.query('UPDATE role_assignments SET revoked_at = now() WHERE membership_id = $1', [
        world.manager.membershipId,
      ]),
    );
    expect((await reset(owner)).status).toBe(204);
  });

  it('PLT-05 a PIN that is easy to guess is refused when it is set, and one set before keeps working', async () => {
    const world = await createWorld(adminUrl, { label: 'pin-simple' });
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const path = `/staff/${world.attendant.membershipId}/pin/reset`;
    for (const temporaryPin of ['1234', '7777', '1212', '1987']) {
      const response = await manager.post(path, { temporaryPin });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain('PIN_TOO_SIMPLE');
    }
    // A PIN from before the rule signs in and works; the phone is told to ask for another.
    await withClient(adminUrl, async (admin) =>
      admin.query('UPDATE staff_pins SET pin_hash = $1 WHERE membership_id = $2', [
        await hashPin('1234'),
        world.attendant.membershipId,
      ]),
    );
    const response = await deviceSignIn(baseUrl, world, world.attendant, '1234');
    expect(response.status).toBe(200);
    const session = (await response.json()) as { token: string };
    expect(session).toMatchObject({ mustChangePin: false, pinTooSimple: true });
    const phone = client(baseUrl, { bearer: session.token });
    expect((await phone.get('/settings')).status).toBe(200);
    const change = (newPin: string) =>
      phone.post('/device/change-pin', { currentPin: '1234', newPin });
    expect((await change('4321')).status).toBe(400);
    expect((await change('4826')).status).toBe(204);
    expect(
      await (await deviceSignIn(baseUrl, world, world.attendant, '4826')).json(),
    ).toMatchObject({ pinTooSimple: false });
  });
});

describe('PLT-07 device idle timeout', () => {
  it('PLT-07 sign-in tells the device its idle timeout, default 5 minutes, set in settings', async () => {
    const world = await createWorld(adminUrl, { label: 'idle' });
    expect((await (await deviceSignIn(baseUrl, world, world.attendant)).json()).idleMinutes).toBe(
      5,
    );
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    expect((await owner.patch('/settings', { deviceIdleMinutes: 10 })).status).toBe(200);
    expect((await (await deviceSignIn(baseUrl, world, world.attendant)).json()).idleMinutes).toBe(
      10,
    );
  });
});
