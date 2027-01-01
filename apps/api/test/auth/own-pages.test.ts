// NFR-04: what a page that is not ours can make a signed-in person's browser send.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { bootApp, createWorld, deviceClient, signIn, type World } from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let world: World;
let cookie: string;

beforeAll(async () => {
  const booted = await bootApp();
  ({ app, baseUrl } = booted);
  world = await createWorld(inject('testDatabase').adminUrl, { label: 'own-pages' });
  const owner = (await signIn(baseUrl, world.owner.email, world.tenantId)) as Awaited<
    ReturnType<typeof signIn>
  > & { cookies: Map<string, string> };
  cookie = [...owner.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
});
afterAll(() => app?.close());

const send = (
  headers: Record<string, string>,
  body = '{"receiptFooter":"Thanks"}',
  method = 'PATCH',
) =>
  fetch(new URL('/settings', baseUrl), {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });

it('NFR-04 a change with the session cookie is taken from our own pages alone', async () => {
  const own = process.env.APP_URL!;
  expect((await send({ cookie, origin: own })).status).toBe(200);
  for (const origin of [
    'https://files.dipledger.com',
    'https://example.com',
    'null',
    `${own}.evil.com`,
  ])
    expect([origin, (await send({ cookie, origin })).status]).toEqual([origin, 403]);
  expect((await send({ cookie })).status).toBe(403);
});

it('NFR-04 a plain form is not read, from wherever it comes', async () => {
  const response = await fetch(new URL('/notifications/push', baseUrl), {
    method: 'POST',
    headers: {
      cookie,
      origin: process.env.APP_URL!,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'kind=browser&endpoint=https://fcm.googleapis.com/x&p256dh=a&auth=b',
  });
  expect(response.status).toBe(400);
});

it('NFR-04 the station app, which sends no cookie and no origin, goes on as before', async () => {
  const phone = await deviceClient(baseUrl, world, world.attendant);
  const response = await phone.request('POST', '/sync/token', {}, { origin: '' });
  expect([200, 201]).toContain(response.status);
});
