// BIL-08, ROLE-05: an open till can be finished after the plan lost the mart or the cashier the right.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  at,
  cash,
  line,
  openTill,
  put,
  read,
  rows,
  sale,
  tillWorld,
  type TillWorld,
} from './till-world.js';

const shared = tillWorld();
let { world, owner, bread } = shared as TillWorld;
beforeEach(() => {
  ({ world, owner, bread } = shared);
});

const sell = (tillId: string, minute: number, seq: number) =>
  put(
    'mart_sales',
    minute,
    sale(tillId, seq, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
  );
const close = (tillId: string, minute: number, declared: string) =>
  put('till_closings', minute, {
    till_session_id: tillId,
    attempt: 1,
    declared_cash_kobo: declared,
    cash_count: null,
  });
const statusOf = async (tillId: string) =>
  (await rows<{ status: string }>('SELECT status FROM till_sessions WHERE id = $1', [tillId]))[0]!
    .status;

describe('a till that is open when something is taken away', () => {
  it('BIL-08 BR-SUB-09 sells on and closes after the phone knew that the plan has no mart; no new one opens', async () => {
    const tillId = await openTill();
    await withoutMart();
    expect(await sell(tillId, 20, 1)).toMatchObject({
      status: 'applied',
      code: 'FEATURE_NOT_IN_PLAN',
    });
    expect(await close(tillId, 30, '620000')).toMatchObject({
      status: 'applied',
      code: 'FEATURE_NOT_IN_PLAN',
    });
    expect(await statusOf(tillId)).toBe('closed');
    expect(
      await put('till_sessions', 31, {
        cashier_id: world.attendant.userId,
        opening_float_kobo: '0',
      }),
    ).toMatchObject({ status: 'rejected', code: 'FEATURE_NOT_IN_PLAN' });
  });

  it('BIL-08 a till that the phone opened after it knew does not run on', async () => {
    const tillId = await openTill(15);
    await withoutMart();
    expect(await sell(tillId, 20, 1)).toMatchObject({
      status: 'rejected',
      code: 'FEATURE_NOT_IN_PLAN',
    });
  });

  it('ROLE-05 its cashier closes it after losing the right, for a manager to look at, and sells no more', async () => {
    const tillId = await openTill();
    expect(await sell(tillId, 5, 1)).toMatchObject({ status: 'applied' });
    await rows(
      `UPDATE role_assignments SET revoked_at = $2 WHERE membership_id = $1 AND role = 'mart_cashier'`,
      [world.attendant.membershipId, at(10)],
    );
    await rows('UPDATE devices SET people_known_at = $2 WHERE id = $1', [world.device.id, at(11)]);
    expect(await sell(tillId, 20, 2)).toMatchObject({
      status: 'rejected',
      code: 'PERMISSION_DENIED',
    });
    expect(await close(tillId, 30, '620000')).toMatchObject({
      status: 'held',
      code: 'CREATOR_CHANGED',
    });
    const held = await read<{ id: string; status: string; code: string }[]>(
      await owner.get('/sync/attention'),
    );
    const item = held.find((each) => each.code === 'CREATOR_CHANGED')!;
    expect((await owner.post(`/sync/attention/${item.id}/approve`, {})).status).toBe(204);
    expect(await statusOf(tillId)).toBe('closed');
  });

  it('ROLE-05 somebody else cannot close it that way', async () => {
    const tillId = await openTill();
    await rows(
      `UPDATE role_assignments SET revoked_at = $2 WHERE membership_id = $1 AND role = 'mart_cashier'`,
      [world.attendant.membershipId, at(10)],
    );
    await rows('UPDATE devices SET people_known_at = $2 WHERE id = $1', [world.device.id, at(11)]);
    await rows('UPDATE till_sessions SET cashier_id = $2 WHERE id = $1', [
      tillId,
      world.owner.userId,
    ]);
    expect(await close(tillId, 30, '500000')).toMatchObject({ status: 'rejected' });
  });
});

/** The plan loses the mart, and the phone was told so at minute 10. */
async function withoutMart() {
  await rows(
    `WITH version AS (
       INSERT INTO plan_versions (id, plan_id, version, price_per_station_kobo)
       VALUES (gen_random_uuid(), '00000000-0000-4000-8000-000000000001',
               (SELECT min(version) - 1 FROM plan_versions WHERE plan_id = '00000000-0000-4000-8000-000000000001'), 0)
       RETURNING id),
     features AS (
       INSERT INTO plan_version_features (plan_version_id, feature_key, enabled)
       SELECT id, 'forecourt.shifts', true FROM version)
     UPDATE subscriptions SET plan_version_id = (SELECT id FROM version) WHERE tenant_id = $1`,
  );
  await rows(
    `INSERT INTO device_entitlement_syncs (tenant_id, device_id, synced_at, features)
     VALUES ($1, $2, $3, '{"forecourt.shifts": true, "mart.pos": true}'),
            ($1, $2, $4, '{"forecourt.shifts": true, "mart.pos": false}')`,
    [world.tenantId, world.device.id, at(-1), at(10)],
  );
}
