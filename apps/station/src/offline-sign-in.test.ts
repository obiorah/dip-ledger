import type { DevicePerson } from '@dip-ledger/contracts';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import {
  ApiError,
  messageFor,
  NetworkError,
  watchServerContact,
  type StaffSession,
  type StationApi,
} from './api';
import { advanceSeen, createStaffSignIn, recordContact, SessionOverError } from './offline-sign-in';
import { memoryStaffVault } from './staff-vault';

const HOUR = 3_600_000;
const CREDENTIAL = 'tenant.device-1.secret';
const SESSION: StaffSession = {
  token: 'token-1',
  userId: 'user-1',
  expiresAt: '2026-12-19T20:00:00.000Z',
  staffNumber: '0003',
  name: 'Bisi Ade',
  mustChangePin: false,
  idleMinutes: 5,
};

/** A server with one person, whose PIN and state the test can change, and a switch for the network. */
function setUp() {
  const clock = { now: Date.UTC(2026, 11, 19, 8) };
  const now = () => clock.now;
  const server = {
    reachable: true,
    pin: '1357',
    mustChange: false,
    refusal: '',
    expiresAt: '',
    /** The server's clock, when the test sets one: DEV-07 sends it with the sign-in. */
    time: 0,
  };
  const signIn = jest.fn(async (_credential: string, _staffNumber: string, pin: string) => {
    if (!server.reachable) throw new NetworkError();
    if (server.refusal) throw new ApiError(403, server.refusal, 'refused');
    if (pin !== server.pin) throw new ApiError(401, 'WRONG_PIN', 'wrong');
    return {
      ...SESSION,
      mustChangePin: server.mustChange,
      expiresAt: server.expiresAt || SESSION.expiresAt,
      ...(server.time ? { serverTime: new Date(server.time).toISOString() } : {}),
    };
  });
  const raw = {
    signIn,
    redeemInvite: jest.fn(async () => ({ ...SESSION, staffNumber: '0007' })),
    changePin: jest.fn(async () => undefined),
    syncToken: jest.fn(async () => {
      if (!server.reachable) throw new NetworkError();
      return {};
    }),
    syncUpload: jest.fn(async () => {
      if (!server.reachable) throw new NetworkError();
      return { results: [], deviceRevoked: false };
    }),
  } as unknown as StationApi;
  const vault = memoryStaffVault();
  const api = watchServerContact(raw, recordContact(vault, now));
  const deactivated = new Set<string>();
  const start = () =>
    createStaffSignIn(api, vault, async (userId) => deactivated.has(userId), 2, now);
  return { clock, deactivated, server, signIn, vault, start, staff: start() };
}

/** Lets what the sign-in keeps in the background finish. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

const failureOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => messageFor(error),
  );

describe('DEV-07 signing in with a PIN while offline', () => {
  it('DEV-07 signs in offline someone who has signed in on this device online, also after a restart', async () => {
    const { server, start, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;

    expect(await staff.api.signIn(CREDENTIAL, '0003', '1357')).toMatchObject({
      token: '',
      userId: 'user-1',
      name: 'Bisi Ade',
      idleMinutes: 5,
    });
    expect(await start().api.signIn(CREDENTIAL, ' 0003 ', '1357')).toMatchObject({ token: '' });
  });

  it('DEV-07 keeps the PIN only as a hash of 1,000 rounds, as the app makes it', async () => {
    const { vault } = setUp();
    const signIn = jest.fn().mockResolvedValueOnce(SESSION).mockRejectedValue(new NetworkError());
    // No number of rounds given, as in the app.
    const staff = createStaffSignIn({ signIn } as unknown as StationApi, vault, async () => false);
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    // Signing in offline waits for the hash to be kept, whether or not it is let in.
    await staff.api.signIn(CREDENTIAL, '0003', '1357').catch(() => undefined);
    const kept = (await vault.get('0003'))!;
    expect(kept.iterations).toBe(1000);
    const hash = pbkdf2(sha256, '1357', hexToBytes(kept.salt), { c: 1000, dkLen: 32 });
    expect(kept.hash).toBe(bytesToHex(hash));
  });

  it('DEV-07 tells someone new to the device that they need a connection', async () => {
    const { server, staff } = setUp();
    server.reachable = false;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(
      /^Could not reach the server\..*once you have signed in on this device with one\.$/,
    );
  });

  it('PLT-05 never keeps the PIN itself, and salts each hash', async () => {
    const { vault, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    await staff.forget('nobody');
    const first = vault.records.get('0003')!;
    expect(JSON.stringify(first)).not.toContain('1357');
    expect(first.salt).toMatch(/^[0-9a-f]{32}$/);
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    await staff.forget('nobody');
    expect(vault.records.get('0003')!.hash).not.toBe(first.hash);
  });

  it('PLT-05 five wrong PINs offline lock the person, even with the right PIN and after a restart', async () => {
    const { server, start, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '0000'))).toBe(
        'Wrong staff number or PIN.',
      );
    }
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '0000'))).toMatch(
      /^Too many wrong/,
    );
    expect(await failureOf(start().api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(
      /^Too many wrong/,
    );
  });

  it('PLT-05 tells the server once about wrong PINs typed offline', async () => {
    const { server, signIn, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    await failureOf(staff.api.signIn(CREDENTIAL, '0003', '0000'));
    await failureOf(staff.api.signIn(CREDENTIAL, '0003', '0000'));
    server.reachable = true;
    await failureOf(staff.api.signIn(CREDENTIAL, '0003', '0000'));
    expect(signIn).toHaveBeenLastCalledWith(CREDENTIAL, '0003', '0000', 2);
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    expect(signIn).toHaveBeenLastCalledWith(CREDENTIAL, '0003', '1357');
  });

  it('PLT-05 wrong PINs typed online count towards the offline lock', async () => {
    const { server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    for (let i = 0; i < 4; i++) await failureOf(staff.api.signIn(CREDENTIAL, '0003', '0000'));
    server.reachable = false;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '0000'))).toMatch(
      /^Too many wrong/,
    );
  });

  it('PLT-05 someone the server locked cannot sign in by going offline', async () => {
    const { server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.refusal = 'PIN_LOCKED';
    await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'));
    server.reachable = false;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(
      /^Too many wrong/,
    );
  });

  it('DEV-07 does not use what was kept under another registration', async () => {
    const { server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    expect(await failureOf(staff.api.signIn('tenant.device-2.secret', '0003', '1357'))).toMatch(
      /^Could not reach/,
    );
  });

  it('PLT-04 someone who joined with an invite code can sign in offline afterwards', async () => {
    const { server, staff } = setUp();
    await staff.api.redeemInvite(CREDENTIAL, 'ABCD2345', '2468');
    server.reachable = false;
    expect((await staff.api.signIn(CREDENTIAL, '0007', '2468')).token).toBe('');
  });
});

describe('PLT-10 the synced list of deactivated staff', () => {
  it('PLT-10 refuses the offline sign-in of someone on the list, also within the 72 hours, and counts no wrong PIN', async () => {
    const { deactivated, server, start, staff, vault } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
    deactivated.add('user-1');
    for (const one of [staff, start()]) {
      expect(await failureOf(one.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(
        /^Your account was deactivated\./,
      );
    }
    expect(vault.records.get('0003')!.failures).toBe(0);
  });

  it('PLT-10 refuses nobody else', async () => {
    const { deactivated, server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    deactivated.add('user-2');
    server.reachable = false;
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
  });

  it('PLT-10 the server decides when it can be reached, so a reactivated person signs in again', async () => {
    const { deactivated, staff } = setUp();
    deactivated.add('user-1');
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('token-1');
  });
});

describe('DEV-07 the 72-hour limit on signing in offline', () => {
  const TOO_LONG = /^This device has not reached the server for more than 72 hours\. Connect it/;

  it('DEV-07 signs in up to 72 hours after the last contact, and not after, also after a restart', async () => {
    const { clock, server, start, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    clock.now += 72 * HOUR;
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
    clock.now += 1;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(TOO_LONG);
    expect(await failureOf(start().api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(TOO_LONG);

    server.reachable = true;
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('token-1');
    server.reachable = false;
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
  });

  it('DEV-07 counts from when the device last reached the server, not from the sign-in', async () => {
    const { clock, server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    clock.now += 71 * HOUR;
    await staff.api.syncToken('token-1');
    server.reachable = false;
    clock.now += 71 * HOUR;
    await expect(staff.api.syncToken('token-1')).rejects.toBeInstanceOf(NetworkError);
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
    clock.now += 2 * HOUR;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(TOO_LONG);
  });

  it('PLT-10 a refused sign-in does not start the 72 hours again', async () => {
    const { clock, server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    clock.now += 71 * HOUR;
    await failureOf(staff.api.signIn(CREDENTIAL, '0003', '0000'));
    server.reachable = false;
    clock.now += 2 * HOUR;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(TOO_LONG);
  });

  it('DEV-07 DEV-06 an upload made while nobody is signed in does not restart the 72 hours', async () => {
    const { clock, server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    clock.now += 71 * HOUR;
    // With only the credential the device gets no new list of deactivated staff (ADR 0010).
    await staff.api.syncUpload({ credential: CREDENTIAL }, []);
    server.reachable = false;
    clock.now += 2 * HOUR;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(TOO_LONG);

    // A signed-in upload does restart them.
    server.reachable = true;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    clock.now += 71 * HOUR;
    await staff.api.syncUpload({ token: 'token-1' }, []);
    server.reachable = false;
    clock.now += 2 * HOUR;
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
  });

  it('DEV-07 setting the clock back does not stretch the limit', async () => {
    const { clock, server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    clock.now += 70 * HOUR;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    clock.now -= 60 * HOUR;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(
      /^This device's clock was set back\. Connect it/,
    );
  });

  const SET_BACK = /^This device's clock was set back\. Connect it/;

  it('DEV-07 the time the app was running counts, so a clock set back after it needs a connection', async () => {
    const { clock, server, staff, vault } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    await settled();
    server.reachable = false;
    // Nobody signs in for 30 hours, but the app records the time as it runs (foreground,
    // background, every 5 minutes).
    for (let hour = 0; hour < 30; hour++) {
      clock.now += HOUR;
      await advanceSeen(vault, () => clock.now);
    }
    clock.now -= 20 * HOUR;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(SET_BACK);
  });

  it('DEV-07 the gap (ADR 0009): a clock set back while the app was closed or the phone off is not noticed', async () => {
    const { clock, server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    await settled();
    server.reachable = false;
    // 30 hours with the app closed, so nothing records the time; then the clock goes back 20 hours.
    clock.now += 30 * HOUR;
    clock.now -= 20 * HOUR;
    // Not noticed: the 72 hours stretch by those 20 hours. No more than the time the app was closed.
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
    clock.now += 62 * HOUR;
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
    clock.now += 1;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(TOO_LONG);
  });

  it('DEV-07 a clock that was ahead and is put right works offline again after an online sign-in', async () => {
    const { clock, server, staff, vault } = setUp();
    const real = clock.now;
    server.time = real;
    // The device clock is 10 hours ahead, and the app runs on it for an hour.
    clock.now = real + 10 * HOUR;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    clock.now += HOUR;
    await advanceSeen(vault, () => clock.now);
    // The clock is put right. Last seen only moves forward, so offline this looks like a clock set back.
    clock.now = real + HOUR;
    server.time = clock.now;
    server.reachable = false;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(SET_BACK);
    // Other calls reaching the server do not reset it: only a sign-in does.
    server.reachable = true;
    await staff.api.syncToken('token-1');
    server.reachable = false;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(SET_BACK);
    server.reachable = true;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    await settled();
    server.reachable = false;
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
  });

  it('DEV-07 an online sign-in resets last seen to the server time, so correcting a fast clock is fine', async () => {
    const { clock, server, staff } = setUp();
    const real = clock.now;
    server.time = real;
    clock.now = real + HOUR;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    await settled();
    server.reachable = false;
    clock.now = real + 60_000;
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
  });

  it('DEV-07 a slow clock is not taken for one set back: last seen is never reset past the device clock', async () => {
    const { clock, server, staff } = setUp();
    server.time = clock.now + 10 * HOUR;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    await settled();
    server.reachable = false;
    clock.now += 60_000;
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('');
  });

  it('PLT-05 a try after the limit is not counted as a wrong PIN', async () => {
    const { clock, server, vault, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    clock.now += 73 * HOUR;
    await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'));
    expect(vault.records.get('0003')).toMatchObject({ failures: 0, unreported: 0 });
  });
});

describe('DEV-07 when the connection returns', () => {
  it('DEV-07 repeats the sign-in with the server, once', async () => {
    const { server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    expect(await staff.resume()).toBeNull();
    server.reachable = false;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    await expect(staff.resume()).rejects.toBeInstanceOf(NetworkError);
    server.reachable = true;
    expect(await staff.resume()).toMatchObject({ token: 'token-1' });
    expect(await staff.resume()).toBeNull();
  });

  it('PLT-05 an offline session ends 12 hours after the PIN, and reconnecting later does not revive it', async () => {
    const { clock, server, signIn, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    const typedAt = clock.now;
    const offline = await staff.api.signIn(CREDENTIAL, '0003', '1357');
    expect(Date.parse(offline.expiresAt)).toBe(typedAt + 12 * HOUR);

    clock.now = typedAt + 12 * HOUR;
    server.reachable = true;
    const calls = signIn.mock.calls.length;
    await expect(staff.resume()).rejects.toBeInstanceOf(SessionOverError);
    expect(signIn.mock.calls.length).toBe(calls); // No server session is made for it.
    expect(await staff.resume()).toBeNull(); // The held PIN is gone; the next PIN sign-in starts afresh.
    expect((await staff.api.signIn(CREDENTIAL, '0003', '1357')).token).toBe('token-1');
  });

  it('PLT-05 reconnecting within the 12 hours still gets a server session', async () => {
    const { clock, server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    const typedAt = clock.now;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    clock.now += 12 * HOUR - 1;
    server.reachable = true;
    // The server's session would run 12 hours from now; the phone keeps the end 12 hours after the PIN.
    server.expiresAt = new Date(clock.now + 12 * HOUR).toISOString();
    expect(await staff.resume()).toMatchObject({
      token: 'token-1',
      expiresAt: new Date(typedAt + 12 * HOUR).toISOString(),
    });
  });

  it('DEV-07 forgets the held PIN when the person signs out', async () => {
    const { server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    staff.signedOut();
    server.reachable = true;
    expect(await staff.resume()).toBeNull();
  });

  it('PLT-06 PLT-10 a PIN the server no longer accepts stops working offline too', async () => {
    const { server, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = true;
    server.pin = '9182'; // Reset by a manager; a deactivated person gets the same answer.
    expect(await failureOf(staff.resume())).toBe('Wrong staff number or PIN.');
    server.reachable = false;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(/^Could not/);
  });

  it('PLT-06 a temporary PIN never works offline, and the new one does', async () => {
    const { server, staff } = setUp();
    server.mustChange = true;
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    server.reachable = false;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(/^Could not/);
    await staff.api.changePin('token-1', '1357', '2468');
    expect((await staff.api.signIn(CREDENTIAL, '0003', '2468')).token).toBe('');
  });

  it('DEV-02 forgets everyone when the device is removed', async () => {
    const { server, vault, staff } = setUp();
    await staff.api.signIn(CREDENTIAL, '0003', '1357');
    await staff.clear();
    expect(vault.records.size).toBe(0);
    server.reachable = false;
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1357'))).toMatch(/^Could not/);
  });
});

describe('ROLE-05 what the server says of the people of this device', () => {
  const PERSON: DevicePerson = {
    userId: 'user-1',
    staffNumber: '0003',
    name: 'Bisi Ade',
    maySignIn: true,
    permissions: ['shift.open'],
    mustChangePin: false,
    pinSetAt: '2026-12-18T09:00:00.000Z',
  };
  const signedInOnce = async () => {
    const all = setUp();
    await all.staff.api.signIn(CREDENTIAL, '0003', '1357');
    await settled();
    all.clock.now += 1000;
    return { ...all, offlineNow: () => ((all.server.reachable = false), all) };
  };

  it('ROLE-05 DEV-07 the offline PIN gives the rights and the name of the last sync', async () => {
    const { staff, clock, offlineNow } = await signedInOnce();
    await staff.update(CREDENTIAL, [{ ...PERSON, name: 'Bisi Bello' }], clock.now);
    offlineNow();
    expect(await staff.api.signIn(CREDENTIAL, '0003', '1357')).toMatchObject({
      name: 'Bisi Bello',
      permissions: ['shift.open'],
    });
  });

  it.each([
    ['somebody missing from the list', []],
    ['somebody with no role here', [{ ...PERSON, maySignIn: false, permissions: [] }]],
    ['a PIN that was reset', [{ ...PERSON, mustChangePin: true }]],
  ])('PLT-06 PLT-10 drops the offline copy of %s', async (_, people) => {
    const { staff, clock, vault } = await signedInOnce();
    await staff.update(CREDENTIAL, people, clock.now);
    expect(await vault.get('0003')).toBeNull();
  });

  it('PLT-06 drops the copy of a PIN that was changed on another phone', async () => {
    const { staff, clock, vault } = await signedInOnce();
    await staff.update(CREDENTIAL, [PERSON], clock.now);
    expect(await vault.get('0003')).not.toBeNull();
    const later = { ...PERSON, pinSetAt: '2026-12-19T10:00:00.000Z' };
    await staff.update(CREDENTIAL, [later], clock.now);
    expect(await vault.get('0003')).toBeNull();
  });

  it('ROLE-05 a list asked for before the sign-in does not undo it', async () => {
    const { staff, clock, vault } = await signedInOnce();
    await staff.update(CREDENTIAL, [], clock.now - 5000);
    expect(await vault.get('0003')).not.toBeNull();
  });

  it('PLT-05 a PIN that is too simple works offline until another is set, and then only the other', async () => {
    const { server, signIn, staff } = setUp();
    server.pin = '1234';
    signIn.mockResolvedValueOnce({ ...SESSION, pinTooSimple: true } as never);
    await staff.api.signIn(CREDENTIAL, '0003', '1234');
    server.reachable = false;
    expect(await staff.api.signIn(CREDENTIAL, '0003', '1234')).toMatchObject({ token: '' });
    await staff.api.changePin('token-1', '1234', '4826');
    expect(await staff.api.signIn(CREDENTIAL, '0003', '4826')).toMatchObject({ token: '' });
    expect(await failureOf(staff.api.signIn(CREDENTIAL, '0003', '1234'))).toMatch(/PIN/);
  });
});
