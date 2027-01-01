// PLT-01 cross-tenant suite for endpoints: every route the API serves is classified in routes.ts,
// and every tenant route passes its cross-tenant check with two tenants.
import 'reflect-metadata';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { REQUIRED_PERMISSION } from '../../src/auth/decorators.js';
import { createWorld, deviceClient, leaks, signIn } from '../support/world.js';
import { NO_PERMISSION } from './no-permission.js';
import { ROUTES, type TwoTenants } from './routes.js';

let app: INestApplication;
let env: TwoTenants;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, DiscoveryModule],
  }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();
  const adminUrl = inject('testDatabase').adminUrl;
  const a = await createWorld(adminUrl, { label: 'routes-a' });
  const b = await createWorld(adminUrl, { label: 'routes-b' });
  env = {
    app,
    baseUrl,
    adminUrl,
    a,
    b,
    ownerA: await signIn(baseUrl, a.owner.email, a.tenantId),
    managerA: await signIn(baseUrl, a.manager.email, a.tenantId),
    deviceA: await deviceClient(baseUrl, a, a.attendant),
  };
});

afterAll(() => app?.close());

interface Served {
  route: string;
  /** What @RequirePermission names on the handler or its controller, as PermissionGuard reads it. */
  permission: string | undefined;
}

function served(): Served[] {
  const scanner = new MetadataScanner();
  const routes: Served[] = [];
  for (const controller of app.get(DiscoveryService).getControllers()) {
    const { instance, metatype } = controller;
    if (!instance || !metatype) continue;
    const prefixes = asArray(Reflect.getMetadata(PATH_METADATA, metatype) as string | string[]);
    const prototype = Object.getPrototypeOf(instance) as object;
    for (const methodName of scanner.getAllMethodNames(prototype)) {
      const handler = (prototype as Record<string, unknown>)[methodName] as object;
      const paths = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
      if (paths === undefined) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
      for (const prefix of prefixes) {
        for (const path of asArray(paths))
          routes.push({
            route: `${method} ${joinPath(prefix, path)}`,
            permission: (Reflect.getMetadata(REQUIRED_PERMISSION, handler) ??
              Reflect.getMetadata(REQUIRED_PERMISSION, metatype)) as string | undefined,
          });
      }
    }
  }
  return routes;
}

const servedRoutes = () =>
  served()
    .map(({ route }) => route)
    .sort();

function asArray(value: string | string[] | undefined): string[] {
  if (value === undefined) return ['/'];
  return Array.isArray(value) ? value : [value];
}

function joinPath(...parts: string[]): string {
  const joined = parts
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
  return `/${joined}`;
}

it('PLT-01 every route the API serves is classified for tenant access', () => {
  expect(servedRoutes()).toEqual(Object.keys(ROUTES).sort());
});

it('ROLE-02 every tenant route names the permission it needs, or is listed here with the reason it does not', () => {
  const unmarked = served()
    .filter(({ route, permission }) => ROUTES[route]?.access === 'tenant' && !permission)
    .map(({ route }) => route);
  expect(unmarked.sort()).toEqual(Object.keys(NO_PERMISSION).sort());
});

it('PLT-01 public routes return no tenant data', async () => {
  for (const [route, entry] of Object.entries(ROUTES)) {
    if (entry.access !== 'public') continue;
    const [method, path] = route.split(' ');
    const response = await fetch(new URL(path!, env.baseUrl), { method });
    expect(response.status).toBeLessThan(500);
    const text = await response.text();
    expect([...leaks(text, env.a), ...leaks(text, env.b)]).toEqual([]);
  }
});

it('ROLE-01 only holders of price.station.end, pump.service.set and sync.attention.decide may use them', async () => {
  // A's attendant holds none of the three. The guard answers before any lookup.
  const id = env.a.stationId;
  for (const [path, body] of [
    ['/prices/return-to-company', { productId: id, stationId: id }],
    [`/pumps/${id}/service`, { outOfService: true, reason: 'x' }],
    [`/sync/attention/${id}/approve`, {}],
    [`/sync/attention/${id}/refuse`, { reason: 'Not mine' }],
    ['/sync/attention/dealt', { ids: [id] }],
  ] as const) {
    expect([path, (await env.deviceA.post(path, body)).status]).toEqual([path, 403]);
  }
});

for (const [route, entry] of Object.entries(ROUTES)) {
  if (entry.access !== 'admin') continue;
  it(`ADM-01 ${route} is for platform admins alone`, async () => {
    expect(await entry.refusals(env)).toEqual([]);
  });
}

for (const [route, entry] of Object.entries(ROUTES)) {
  if (entry.access !== 'tenant') continue;
  it(`PLT-01 ${route} returns no other tenant's data`, async () => {
    expect(await entry.crossTenant(env)).toEqual([]);
  });
}
