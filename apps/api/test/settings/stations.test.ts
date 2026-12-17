// GET /stations: the back office's station pickers, scoped by the caller's roles (ROLE-02).
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { bootApp, createWorld, signIn } from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});

afterAll(() => app?.close());

it('ROLE-02 the owner lists every station; a station manager lists only their own', async () => {
  const world = await createWorld(adminUrl, { label: 'stations' });

  const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  const all = await owner.get('/stations');
  expect(all.status).toBe(200);
  expect(await all.json()).toEqual([
    { id: world.stationId, name: 'Main' },
    { id: world.otherStationId, name: 'Other' },
  ]);

  const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  const own = await manager.get('/stations');
  expect(await own.json()).toEqual([{ id: world.stationId, name: 'Main' }]);
});
