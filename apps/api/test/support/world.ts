// Test support: a whole tenant (owner, station manager, attendant with a PIN, a device, a pending
// invitation, an audit entry) made by the superuser, and HTTP clients signed in as its people.
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureHttp, HTTP_OPTIONS } from '../../src/common/http-app.js';
import { randomBytes, randomUUID } from 'node:crypto';
import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hashPassword } from 'better-auth/crypto';
import { hashPin, sha256 } from '@dip-ledger/db';
import { INVITE_CODE_ALPHABET } from '@dip-ledger/domain';
import { withClient } from '@dip-ledger/db/testing';
import { AppModule } from '../../src/app.module.js';
import { MailService, type MailMessage } from '../../src/mail/mail.service.js';

export const PASSWORD = 'correct-horse-battery';
export const PLAN_VERSIONS = {
  starter: '00000000-0000-4000-8000-000000000101',
  growth: '00000000-0000-4000-8000-000000000102',
  enterprise: '00000000-0000-4000-8000-000000000103',
} as const;

export interface Person {
  userId: string;
  membershipId: string;
  name: string;
  email: string;
  staffNumber: string;
  pin: string;
  /** Role assignment ids, in the order the roles were given. */
  assignmentIds: string[];
}

export interface World {
  tenantId: string;
  name: string;
  stationId: string;
  otherStationId: string;
  device: { id: string; secret: string; credential: string };
  owner: Person;
  manager: Person;
  attendant: Person;
  /** A pending invitation by code, and its code. */
  invitation: { id: string; code: string; token: string; tokenInvitationId: string };
  auditAction: string;
}

let counter = 0;

export async function bootApp(): Promise<{
  app: INestApplication;
  baseUrl: string;
  mail: MailMessage[];
}> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
    ...HTTP_OPTIONS,
  });
  configureHttp(app);
  await app.listen(0, '127.0.0.1');
  return { app, baseUrl: await app.getUrl(), mail: app.get(MailService).sent };
}

export async function createWorld(
  adminUrl: string,
  options: {
    plan?: keyof typeof PLAN_VERSIONS;
    label?: string;
    /** BIL-04. A trial is held to 3 stations (BR-SUB-01), so the tests run on a paid plan unless they say so. */
    status?: 'trialing' | 'active' | 'past_due' | 'read_only' | 'cancelled';
  } = {},
): Promise<World> {
  const label = options.label ?? `t${++counter}`;
  const tenantId = randomUUID();
  const passwordHash = await hashPassword(PASSWORD);
  return withClient(adminUrl, async (admin) => {
    const name = `Business ${label} ${tenantId.slice(0, 6)}`;
    await admin.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
    await admin.query(
      `INSERT INTO subscriptions (tenant_id, plan_version_id, status) VALUES ($1, $2, $3)`,
      [tenantId, PLAN_VERSIONS[options.plan ?? 'growth'], options.status ?? 'active'],
    );
    const stationId = randomUUID();
    const otherStationId = randomUUID();
    for (const [id, stationName] of [
      [stationId, 'Main'],
      [otherStationId, 'Other'],
    ]) {
      await admin.query('INSERT INTO stations (id, tenant_id, name) VALUES ($1, $2, $3)', [
        id,
        tenantId,
        stationName,
      ]);
    }
    const deviceId = randomUUID();
    const secret = `secret-${randomUUID()}`;
    await admin.query(
      'INSERT INTO devices (id, tenant_id, station_id, name, secret_hash) VALUES ($1, $2, $3, $4, $5)',
      [deviceId, tenantId, stationId, 'Tablet', sha256(secret)],
    );

    const person = async (
      staffNumber: string,
      roles: { role: string; stationId: string | null }[],
    ): Promise<Person> => {
      const userId = randomUUID();
      const membershipId = randomUUID();
      const email = `${label}-${staffNumber}-${userId.slice(0, 6)}@example.com`;
      const personName = `Person ${staffNumber} of ${label}`;
      await admin.query(
        'INSERT INTO users (id, name, email, email_verified) VALUES ($1, $2, $3, true)',
        [userId, personName, email],
      );
      await admin.query(
        `INSERT INTO accounts (account_id, provider_id, user_id, password) VALUES ($1, 'credential', $2, $3)`,
        [userId, userId, passwordHash],
      );
      await admin.query(
        'INSERT INTO memberships (id, tenant_id, user_id, staff_number) VALUES ($1, $2, $3, $4)',
        [membershipId, tenantId, userId, staffNumber],
      );
      const assignmentIds: string[] = [];
      for (const role of roles) {
        const result = await admin.query<{ id: string }>(
          // Granted a month ago, so records the tests backdate were made while the role was held
          // (DEV-03 checks the creator's roles when the record was made).
          `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
           VALUES ($1, $2, $3, $4, now() - interval '30 days') RETURNING id`,
          [tenantId, membershipId, role.role, role.stationId],
        );
        assignmentIds.push(result.rows[0]!.id);
      }
      const pin = '1357';
      await admin.query(
        'INSERT INTO staff_pins (tenant_id, membership_id, pin_hash) VALUES ($1, $2, $3)',
        [tenantId, membershipId, await hashPin(pin)],
      );
      return { userId, membershipId, name: personName, email, staffNumber, pin, assignmentIds };
    };

    const owner = await person('0001', [{ role: 'owner', stationId: null }]);
    const manager = await person('0002', [{ role: 'station_manager', stationId }]);
    const attendant = await person('0003', [{ role: 'pump_attendant', stationId }]);

    const code = Array.from(
      randomBytes(8),
      (byte) => INVITE_CODE_ALPHABET[byte % INVITE_CODE_ALPHABET.length],
    ).join('');
    const invitation = await admin.query<{ id: string }>(
      `INSERT INTO invitations (tenant_id, name, roles, code_hash, expires_at, inviter_id)
       VALUES ($1, 'Code invitee', $2, $3, now() + interval '7 days', $4) RETURNING id`,
      [
        tenantId,
        JSON.stringify([{ role: 'pump_attendant', stationId }]),
        sha256(code),
        owner.userId,
      ],
    );
    const token = `token-${randomUUID()}`;
    const tokenInvitation = await admin.query<{ id: string }>(
      `INSERT INTO invitations (tenant_id, email, name, roles, token_hash, expires_at, inviter_id)
       VALUES ($1, $2, 'Email invitee', $3, $4, now() + interval '7 days', $5) RETURNING id`,
      [
        tenantId,
        `invitee-${tenantId.slice(0, 8)}@example.com`,
        JSON.stringify([{ role: 'mart_cashier', stationId }]),
        sha256(token),
        owner.userId,
      ],
    );
    const auditAction = `seeded.${label}.${tenantId.slice(0, 8)}`;
    await admin.query(
      `INSERT INTO audit_log (tenant_id, user_id, station_id, action, entity_type) VALUES ($1, $2, $3, $4, 'test')`,
      [tenantId, owner.userId, stationId, auditAction],
    );

    return {
      tenantId,
      name,
      stationId,
      otherStationId,
      device: { id: deviceId, secret, credential: `${tenantId}.${deviceId}.${secret}` },
      owner,
      manager,
      attendant,
      invitation: {
        id: invitation.rows[0]!.id,
        code,
        token,
        tokenInvitationId: tokenInvitation.rows[0]!.id,
      },
      auditAction,
    };
  });
}

export interface ApiClient {
  request(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<Response>;
  get(path: string): Promise<Response>;
  post(path: string, body?: unknown): Promise<Response>;
  patch(path: string, body?: unknown): Promise<Response>;
  /** Sends a file as the request body (SET-08). */
  upload(path: string, file: Uint8Array): Promise<Response>;
}

/** An HTTP client that keeps cookies, as a browser on APP_URL would. */
export function client(
  baseUrl: string,
  auth: { bearer?: string } = {},
): ApiClient & { cookies: Map<string, string> } {
  const cookies = new Map<string, string>();
  const address = `10.${randomBytes(3).join('.')}`;
  const request = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const all: Record<string, string> = {
      origin: process.env.APP_URL ?? 'http://localhost:3000',
      // DEV-12: a current app build, whatever minimum another test file sets in the shared database.
      'x-app-version': '99.0.0',
      'x-forwarded-for': address,
      ...headers,
    };
    if (cookies.size > 0) all.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (auth.bearer) all.authorization = `Bearer ${auth.bearer}`;
    const file = body instanceof Uint8Array;
    if (body !== undefined)
      all['content-type'] = file ? 'application/octet-stream' : 'application/json';
    const response = await fetch(new URL(path, baseUrl), {
      method,
      headers: all,
      body: body === undefined ? undefined : file ? Buffer.from(body) : JSON.stringify(body),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const index = pair!.indexOf('=');
      const name = pair!.slice(0, index);
      const value = pair!.slice(index + 1);
      if (value === '' || /max-age=0/i.test(line)) cookies.delete(name);
      else cookies.set(name, value);
    }
    return response;
  };
  return {
    cookies,
    request,
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body ?? {}),
    patch: (path, body) => request('PATCH', path, body ?? {}),
    upload: (path, file) => request('POST', path, file),
  };
}

/** Signs in with email and password and, if given, makes the tenant active (PLT-03, PLT-08). */
export async function signIn(
  baseUrl: string,
  email: string,
  tenantId?: string,
): Promise<ApiClient> {
  const api = client(baseUrl);
  const response = await api.post('/auth/sign-in/email', { email, password: PASSWORD });
  if (response.status !== 200)
    throw new Error(`sign-in failed: ${response.status} ${await response.text()}`);
  if (tenantId) {
    const active = await api.post('/auth/organization/set-active', { organizationId: tenantId });
    if (active.status !== 200)
      throw new Error(`set-active failed: ${active.status} ${await active.text()}`);
  }
  return api;
}

/** Signs a staff member in on the world's device with staff number and PIN (PLT-05). */
export async function deviceSignIn(
  baseUrl: string,
  world: World,
  person: Person,
  pin = person.pin,
) {
  const response = await fetch(new URL('/device/sign-in', baseUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-credential': world.device.credential },
    body: JSON.stringify({ staffNumber: person.staffNumber, pin }),
  });
  return response;
}

export async function deviceClient(
  baseUrl: string,
  world: World,
  person: Person,
): Promise<ApiClient> {
  const response = await deviceSignIn(baseUrl, world, person);
  if (response.status !== 200)
    throw new Error(`device sign-in failed: ${response.status} ${await response.text()}`);
  const { token } = (await response.json()) as { token: string };
  return client(baseUrl, { bearer: token });
}

/** Every id and name of the world, to check a response leaks none of them. */
export function identifiers(world: World): string[] {
  return [
    world.tenantId,
    world.name,
    world.stationId,
    world.otherStationId,
    world.device.id,
    world.invitation.id,
    world.invitation.tokenInvitationId,
    world.auditAction,
    ...[world.owner, world.manager, world.attendant].flatMap((p) => [
      p.userId,
      p.membershipId,
      p.email,
      p.name,
    ]),
  ];
}

export function leaks(text: string, world: World): string[] {
  return identifiers(world)
    .filter((id) => text.includes(id))
    .map((id) => `response contains ${id}`);
}
