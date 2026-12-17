// BIL-08 the entitlement guard, BIL-12 plan limits, against the seeded Starter, Growth and Enterprise plans.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { AppModule } from '../../src/app.module.js';
import { RequireEntitlement } from '../../src/auth/decorators.js';
import { createWorld, signIn } from '../support/world.js';

/** A route gated by a feature, as the forecourt module's routes will be. Test-only. */
@Controller('entitlement-probe')
class ProbeController {
  @Get()
  @RequireEntitlement('forecourt.shifts')
  probe() {
    return { ok: true };
  }
}

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: [ProbeController],
  }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
  adminUrl = inject('testDatabase').adminUrl;
});

afterAll(() => app?.close());

/** A new version of the Starter plan with the given feature switch and user limit, for one tenant. */
async function customPlan(tenantId: string, feature: boolean, users: number | null): Promise<void> {
  await withClient(adminUrl, async (admin) => {
    const version = randomUUID();
    await admin.query(
      `INSERT INTO plan_versions (id, plan_id, version, price_per_station_kobo)
       VALUES ($1, '00000000-0000-4000-8000-000000000001',
               (SELECT max(version) + 1 FROM plan_versions WHERE plan_id = '00000000-0000-4000-8000-000000000001'), 0)`,
      [version],
    );
    await admin.query(
      `INSERT INTO plan_version_features (plan_version_id, feature_key, enabled) VALUES ($1, 'forecourt.shifts', $2)`,
      [version, feature],
    );
    await admin.query(
      `INSERT INTO plan_version_limits (plan_version_id, limit_key, value) VALUES ($1, 'users', $2)`,
      [version, users],
    );
    await admin.query('UPDATE subscriptions SET plan_version_id = $1 WHERE tenant_id = $2', [
      version,
      tenantId,
    ]);
  });
}

describe('BIL-08 entitlements', () => {
  it('BIL-01 the first plan versions cost ₦40,000, ₦70,000 and ₦100,000 per station per month, in kobo', async () => {
    const prices = await withClient(adminUrl, async (admin) => {
      const result = await admin.query<{ key: string; price: string }>(
        `SELECT p.key, v.price_per_station_kobo::text AS price
           FROM plans p JOIN plan_versions v ON v.plan_id = p.id AND v.version = 1
          ORDER BY p.display_order`,
      );
      return result.rows.map((row) => [row.key, BigInt(row.price)]);
    });
    expect(prices).toEqual([
      ['starter', 4_000_000n],
      ['growth', 7_000_000n],
      ['enterprise', 10_000_000n],
    ]);
  });

  it('BIL-08 the seeded plans exist and a Growth trial reports its features and limits', async () => {
    const plans = await withClient(adminUrl, async (admin) => {
      const result = await admin.query<{ key: string }>(
        'SELECT key FROM plans ORDER BY display_order',
      );
      return result.rows.map((row) => row.key);
    });
    expect(plans).toEqual(['starter', 'growth', 'enterprise']);

    const world = await createWorld(adminUrl, { label: 'ent-growth', plan: 'growth' });
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const entitlements = await (await owner.get('/entitlements')).json();
    expect(entitlements).toMatchObject({
      plan: { key: 'growth' },
      status: 'trialing',
      features: { 'forecourt.shifts': true },
    });
    expect(entitlements.limits.users).toBeNull();
    expect((await owner.get('/entitlement-probe')).status).toBe(200);
  });

  it('BIL-08 a route for a feature not in the plan is refused on the server', async () => {
    const world = await createWorld(adminUrl, { label: 'ent-off', plan: 'starter' });
    await customPlan(world.tenantId, false, null);
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const response = await owner.get('/entitlement-probe');
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('FEATURE_NOT_IN_PLAN');
    expect((await (await owner.get('/entitlements')).json()).features['forecourt.shifts']).toBe(
      false,
    );
  });

  it('BIL-08 a tenant with no subscription has no features', async () => {
    const world = await createWorld(adminUrl, { label: 'ent-none' });
    await withClient(adminUrl, (admin) =>
      admin.query('DELETE FROM subscriptions WHERE tenant_id = $1', [world.tenantId]),
    );
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    expect((await owner.get('/entitlement-probe')).status).toBe(403);
  });
});

describe('BIL-12 plan limits', () => {
  it('BIL-12 an invitation past the user limit is refused, counting pending invitations', async () => {
    const world = await createWorld(adminUrl, { label: 'ent-limit' });
    // Three members and two pending invitations: five users counted.
    await customPlan(world.tenantId, true, 5);
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const refused = await owner.post('/staff/invitations', {
      name: 'One too many',
      roles: [{ role: 'pump_attendant', stationId: world.stationId }],
    });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('PLAN_LIMIT_REACHED');

    // Revoking a pending invitation frees a place.
    expect((await owner.post(`/staff/invitations/${world.invitation.id}/revoke`)).status).toBe(204);
    const allowed = await owner.post('/staff/invitations', {
      name: 'Now there is room',
      roles: [{ role: 'pump_attendant', stationId: world.stationId }],
    });
    expect(allowed.status).toBe(201);
  });
});
