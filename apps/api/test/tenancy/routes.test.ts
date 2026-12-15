// PLT-01 cross-tenant suite for endpoints: every route the API serves is classified in routes.ts,
// and every tenant route passes its cross-tenant check with two tenants.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { AppModule } from '../../src/app.module.js';
import { ROUTES, type TwoTenants } from './routes.js';

let app: INestApplication;
let env: TwoTenants;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, DiscoveryModule],
  }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  await app.listen(0, '127.0.0.1');
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  await withClient(inject('testDatabase').adminUrl, async (admin) => {
    for (const id of [tenantA, tenantB]) {
      await admin.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [id, `Route test ${id}`]);
    }
  });
  env = { app, baseUrl: await app.getUrl(), tenantA, tenantB };
});

afterAll(() => app?.close());

function servedRoutes(): string[] {
  const scanner = new MetadataScanner();
  const routes: string[] = [];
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
        for (const path of asArray(paths)) routes.push(`${method} ${joinPath(prefix, path)}`);
      }
    }
  }
  return routes.sort();
}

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

it('PLT-01 public routes return no tenant data', async () => {
  // Today the only public route is the greeting; this proves the check runs against the live app.
  const response = await fetch(env.baseUrl);
  expect(response.status).toBe(200);
  expect(await response.text()).not.toMatch(new RegExp(`${env.tenantA}|${env.tenantB}`));
});

for (const [route, entry] of Object.entries(ROUTES)) {
  if (entry.access !== 'tenant') continue;
  it(`PLT-01 ${route} returns no other tenant's data`, async () => {
    expect(await entry.crossTenant(env)).toEqual([]);
  });
}
