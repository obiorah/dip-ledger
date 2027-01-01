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

/**
 * A new version of the Starter plan with the given feature switch and user limit, for one tenant.
 * Numbered below the real ones: the highest number is the version on sale, for every test on this database.
 */
async function customPlan(tenantId: string, feature: boolean, users: number | null): Promise<void> {
  await withClient(adminUrl, async (admin) => {
    const version = randomUUID();
    await admin.query(
      `INSERT INTO plan_versions (id, plan_id, version, price_per_station_kobo)
       VALUES ($1, '00000000-0000-4000-8000-000000000001',
               (SELECT min(version) - 1 FROM plan_versions WHERE plan_id = '00000000-0000-4000-8000-000000000001'), 0)`,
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

    const world = await createWorld(adminUrl, {
      label: 'ent-growth',
      plan: 'growth',
      status: 'trialing',
    });
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const entitlements = await (await owner.get('/entitlements')).json();
    expect(entitlements).toMatchObject({
      plan: { key: 'growth' },
      status: 'trialing',
      features: { 'forecourt.shifts': true },
    });
    // Growth: 40 users and 8 devices per station; the test world has two stations. BR-SUB-01: a trial gives 3.
    expect(entitlements.planLimits).toMatchObject({ users: '40', devices: '8' });
    expect(entitlements.stations).toBe('2');
    expect(entitlements.limits).toMatchObject({ users: '80', devices: '16', stations: '3' });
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
  it('BIL-12 the seeded plans carry the CTO limits, per station unless noted', async () => {
    const limits = await withClient(adminUrl, async (admin) => {
      const result = await admin.query<{ plan: string; key: string; value: string | null }>(
        `SELECT p.key AS plan, l.limit_key AS key, l.value::text AS value
           FROM plans p
           JOIN plan_versions v ON v.plan_id = p.id AND v.version = 1
           JOIN plan_version_limits l ON l.plan_version_id = v.id`,
      );
      return Object.fromEntries(result.rows.map((row) => [`${row.plan}.${row.key}`, row.value]));
    });
    expect(limits).toEqual({
      'starter.stations': null,
      'starter.users': '15',
      'starter.devices': '3',
      'starter.storage_gb': '5',
      'starter.api_calls_per_day': '0',
      'starter.ai_monthly_cap_kobo': '0',
      'growth.stations': null,
      'growth.users': '40',
      'growth.devices': '8',
      'growth.storage_gb': '25',
      'growth.api_calls_per_day': '5000',
      'growth.ai_monthly_cap_kobo': '0',
      'enterprise.stations': null,
      'enterprise.users': null,
      'enterprise.devices': null,
      'enterprise.storage_gb': '100',
      'enterprise.api_calls_per_day': '50000',
      // CTO decision, 18 Dec 2026 (migration 0006): ₦10,000 per station per month.
      'enterprise.ai_monthly_cap_kobo': '1000000',
    });
  });

  it('BIL-12 storage and API calls are per tenant, not multiplied by stations', async () => {
    const world = await createWorld(adminUrl, { label: 'ent-tenant-limits', plan: 'enterprise' });
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const entitlements = await (await owner.get('/entitlements')).json();
    expect(entitlements.limits).toMatchObject({
      users: null,
      devices: null,
      storage_gb: '100',
      api_calls_per_day: '50000',
    });
  });

  it('BIL-12 an invitation past the user limit is refused, counting pending invitations', async () => {
    const world = await createWorld(adminUrl, { label: 'ent-limit' });
    // Three members and two pending invitations: five users counted. Three users per station
    // across the world's two stations allows six.
    await customPlan(world.tenantId, true, 3);
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const sixth = await owner.post('/staff/invitations', {
      name: 'The sixth',
      roles: [{ role: 'pump_attendant', stationId: world.stationId }],
    });
    expect(sixth.status).toBe(201);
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

  it('BIL-12 archiving a station lowers the per-station user allowance', async () => {
    const world = await createWorld(adminUrl, { label: 'ent-archive' });
    // Five users counted; three per station allows six with two stations, three with one.
    await customPlan(world.tenantId, true, 3);
    await withClient(adminUrl, (admin) =>
      admin.query('UPDATE stations SET archived_at = now() WHERE id = $1', [world.otherStationId]),
    );
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    expect((await (await owner.get('/entitlements')).json()).limits.users).toBe('3');
    const refused = await owner.post('/staff/invitations', {
      name: 'No room',
      roles: [{ role: 'pump_attendant', stationId: world.stationId }],
    });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('PLAN_LIMIT_REACHED');
  });
});

/** A platform add-on version with the given AI cap row, bought by the tenant. Returns its ids. */
async function buyAddon(
  tenantId: string,
  cap: { followsPlatform: true } | { value: number },
): Promise<{ subscriptionAddonId: string }> {
  return withClient(adminUrl, async (admin) => {
    const addonId = randomUUID();
    const versionId = randomUUID();
    const subscriptionAddonId = randomUUID();
    await admin.query(
      `INSERT INTO addons (id, key, name, display_order, status) VALUES ($1, $2, 'AI', 1, 'active')`,
      [addonId, `ai-${addonId}`],
    );
    await admin.query(
      `INSERT INTO addon_versions (id, addon_id, version, price_per_station_kobo) VALUES ($1, $2, 1, 2500000)`,
      [versionId, addonId],
    );
    await admin.query(
      `INSERT INTO addon_version_plans (addon_version_id, plan_id)
       SELECT $1, v.plan_id FROM subscriptions s JOIN plan_versions v ON v.id = s.plan_version_id
        WHERE s.tenant_id = $2`,
      [versionId, tenantId],
    );
    await admin.query(
      `INSERT INTO addon_version_limits (addon_version_id, plan_id, limit_key, value, follows_platform)
       SELECT $1, plan_id, 'ai_monthly_cap_kobo', $2, $3 FROM addon_version_plans WHERE addon_version_id = $1`,
      'followsPlatform' in cap ? [versionId, null, true] : [versionId, cap.value, false],
    );
    await admin.query(
      `INSERT INTO subscription_addons (id, tenant_id, subscription_id, addon_version_id, status, started_at)
       SELECT $1, $2, id, $3, 'active', now() - interval '10 days' FROM subscriptions WHERE tenant_id = $2`,
      [subscriptionAddonId, tenantId, versionId],
    );
    return { subscriptionAddonId };
  });
}

describe('ADM-12 AI monthly cap', () => {
  it('ADM-12 BIL-13 an AI add-on that follows the platform takes the platform-wide cap; one that overrides keeps its own', async () => {
    // Growth: AI cap 0 on the plan, two stations.
    const world = await createWorld(adminUrl, { label: 'ent-ai-cap' });
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const aiCap = async () => {
      const body = await (await owner.get('/entitlements')).json();
      return [body.planLimits.ai_monthly_cap_kobo, body.limits.ai_monthly_cap_kobo];
    };
    expect(await aiCap()).toEqual(['0', '0']);

    // ADM-12: migration 0009 seeds the platform-wide cap at 1,000,000 kobo (₦10,000) per station per
    // month (CTO decision, 18 Dec 2026); an add-on that follows the platform takes it, per station.
    await buyAddon(world.tenantId, { followsPlatform: true });
    expect(await aiCap()).toEqual(['1000000', '2000000']);

    // BR-SUB-07: the admin raises it; that applies to existing subscribers at once.
    await withClient(adminUrl, (admin) =>
      admin.query(
        `INSERT INTO platform_ai_cap_versions (value_kobo, effective_at, reason)
         VALUES (1200000, now(), 'Raised')`,
      ),
    );
    expect(await aiCap()).toEqual(['1200000', '2400000']);

    // An add-on with its own cap overrides the platform value; the most generous source wins.
    const own = await buyAddon(world.tenantId, { value: 1500000 });
    expect(await aiCap()).toEqual(['1500000', '3000000']);

    // BR-SUB-05: a cancelled add-on gives until its period ends, then stops.
    await withClient(adminUrl, (admin) =>
      admin.query(
        `UPDATE subscription_addons SET status = 'cancelled', ends_at = now() + interval '5 days' WHERE id = $1`,
        [own.subscriptionAddonId],
      ),
    );
    expect(await aiCap()).toEqual(['1500000', '3000000']);
    await withClient(adminUrl, (admin) =>
      admin.query(
        `UPDATE subscription_addons SET ends_at = now() - interval '1 second' WHERE id = $1`,
        [own.subscriptionAddonId],
      ),
    );
    expect(await aiCap()).toEqual(['1200000', '2400000']);
  });

  it('ADM-12 the platform-wide cap is append-only: a change is a new version, never an edit', async () => {
    const refused = (statement: string) =>
      withClient(adminUrl, (admin) => admin.query(statement)).then(
        () => 'allowed',
        (error: { message: string }) => error.message,
      );
    // A far-future version, so the row triggers have a row to fire on and no tenant is affected.
    expect(
      await refused(
        `INSERT INTO platform_ai_cap_versions (value_kobo, effective_at, reason)
         VALUES (1, now() + interval '100 years', 'Row to refuse changes to')`,
      ),
    ).toBe('allowed');
    expect(await refused('UPDATE platform_ai_cap_versions SET value_kobo = 2')).toContain(
      'append-only',
    );
    expect(await refused('DELETE FROM platform_ai_cap_versions')).toContain('append-only');
    // CASCADE, as other tables point at it: without it Postgres refuses before the trigger is asked.
    expect(await refused('TRUNCATE platform_ai_cap_versions CASCADE')).toContain('append-only');
  });

  it('ADM-12 only the AI cap can follow the platform, and a following row has no value of its own', async () => {
    const insert = (limitKey: string, value: number | null) =>
      withClient(adminUrl, async (admin) => {
        const addonId = randomUUID();
        const versionId = randomUUID();
        await admin.query(
          `INSERT INTO addons (id, key, name, display_order, status) VALUES ($1, $2, 'X', 1, 'draft')`,
          [addonId, `x-${addonId}`],
        );
        await admin.query(
          `INSERT INTO addon_versions (id, addon_id, version, price_per_station_kobo) VALUES ($1, $2, 1, 0)`,
          [versionId, addonId],
        );
        await admin.query(
          `INSERT INTO addon_version_plans (addon_version_id, plan_id)
           SELECT $1, id FROM plans WHERE key = 'growth'`,
          [versionId],
        );
        await admin.query(
          `INSERT INTO addon_version_limits (addon_version_id, plan_id, limit_key, value, follows_platform)
           SELECT $1, plan_id, $2, $3, true FROM addon_version_plans WHERE addon_version_id = $1`,
          [versionId, limitKey, value],
        );
      }).then(
        () => 'allowed',
        (error: { message: string }) => error.message,
      );
    expect(await insert('users', null)).toContain('follows_platform_check');
    expect(await insert('ai_monthly_cap_kobo', 5)).toContain('follows_platform_check');
    expect(await insert('ai_monthly_cap_kobo', null)).toBe('allowed');
  });
});
