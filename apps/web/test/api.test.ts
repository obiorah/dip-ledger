import { describe, expect, it, vi } from 'vitest';
import { ApiError, auditQuery, createApi, type Fetch } from '../lib/api';

function fakeFetch(status: number, body?: unknown) {
  return vi.fn<Fetch>(
    async () =>
      new Response(
        body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body),
        { status },
      ),
  );
}

describe('the back office API client', () => {
  it('PLT-03 signs in with the session cookie: credentials included, JSON body', async () => {
    const fetch = fakeFetch(200, { token: 't' });
    await createApi('http://api.test/', fetch).signInWithPassword('a@b.ng', 'secret-pass');
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('http://api.test/auth/sign-in/email');
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
    });
    expect(JSON.parse(init!.body as string)).toEqual({ email: 'a@b.ng', password: 'secret-pass' });
  });

  it('PLT-03 asks for a sign-in code, then signs in with it', async () => {
    const fetch = fakeFetch(200, {});
    const api = createApi('http://api.test', fetch);
    await api.sendEmailCode('a@b.ng');
    await api.signInWithCode('a@b.ng', '123456');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'http://api.test/auth/email-otp/send-verification-otp',
      'http://api.test/auth/sign-in/email-otp',
    ]);
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({
      email: 'a@b.ng',
      type: 'sign-in',
    });
  });

  it("PLT-03 passes on the API's reason, e.g. a locked account", async () => {
    const fetch = fakeFetch(403, {
      code: 'ACCOUNT_LOCKED',
      message: 'Too many failed sign-in attempts. Try again in 15 minutes.',
    });
    const error = await createApi('http://api.test', fetch)
      .signInWithPassword('a@b.ng', 'wrong-pass')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 403, code: 'ACCOUNT_LOCKED' });
    expect((error as Error).message).toMatch(/15 minutes/);
  });

  it('gives a plain message when the API sends no body', async () => {
    const error = await createApi('http://api.test', fakeFetch(401))
      .me()
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 401, message: 'You are signed out. Sign in again.' });
  });

  it('PLT-08 switches business through the organization route', async () => {
    const fetch = fakeFetch(200, {});
    await createApi('http://api.test', fetch).setActiveBusiness('t-1');
    expect(fetch.mock.calls[0]![0]).toBe('http://api.test/auth/organization/set-active');
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({ organizationId: 't-1' });
  });

  it('treats a 204 as done', async () => {
    const fetch = fakeFetch(204);
    await expect(createApi('http://api.test', fetch).revokeDevice('d-1')).resolves.toBeUndefined();
    expect(fetch.mock.calls[0]![0]).toBe('http://api.test/devices/d-1/revoke');
  });

  it('PLT-13 sends only the audit filters that are set, and asks for CSV on export', async () => {
    expect(auditQuery({})).toBe('');
    expect(auditQuery({ action: ' staff.invite ', userId: '', stationId: 's-1' })).toBe(
      '?stationId=s-1&action=staff.invite',
    );
    const fetch = fakeFetch(200, 'seq,serverAt\r\n');
    const csv = await createApi('http://api.test', fetch).auditCsv({ entityType: 'device' });
    expect(fetch.mock.calls[0]![0]).toBe('http://api.test/audit-log?entityType=device&format=csv');
    expect(csv).toBe('seq,serverAt\r\n');
  });

  it('PLT-13 asks for the older or newer page of the audit log, and for every entry in the CSV', async () => {
    const at = '2026-12-20T08:00:00.123456Z~42';
    expect(auditQuery({ action: 'price.set' }, 'json', { before: at })).toBe(
      `?action=price.set&before=${new URLSearchParams({ x: at }).toString().slice(2)}`,
    );
    expect(auditQuery({}, 'json', { after: at })).toBe(
      `?after=${new URLSearchParams({ x: at }).toString().slice(2)}`,
    );
    expect(auditQuery({}, 'csv', { before: at })).toBe('?format=csv');
    const fetch = fakeFetch(200, { entries: [], total: 0, newer: null, older: null });
    await createApi('http://api.test', fetch).audit({}, { before: at });
    expect(fetch.mock.calls[0]![0]).toBe(
      `http://api.test/audit-log?before=${new URLSearchParams({ x: at }).toString().slice(2)}`,
    );
  });

  it('DEV-01 asks for a registration code for one station', async () => {
    const fetch = fakeFetch(201, { code: 'ABCD2345' });
    await createApi('http://api.test', fetch).createRegistrationCode('s-1', 'Pump tablet');
    expect(fetch.mock.calls[0]![0]).toBe('http://api.test/devices/registration-codes');
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({
      stationId: 's-1',
      name: 'Pump tablet',
    });
  });

  it('PLT-10 reactivates a person with an optional reason', async () => {
    const fetch = fakeFetch(204);
    await createApi('http://api.test', fetch).reactivate('m-2', 'Came back');
    expect(fetch.mock.calls[0]![0]).toBe('http://api.test/staff/m-2/reactivate');
    expect(fetch.mock.calls[0]![1]!.method).toBe('POST');
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({ reason: 'Came back' });
  });
});
