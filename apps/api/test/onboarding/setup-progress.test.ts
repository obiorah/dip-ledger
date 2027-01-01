// ONB-03, ONB-04: the setup wizard's progress, through the endpoints the wizard's forms use.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import type { SetupProgress, SetupStepKey } from '@dip-ledger/domain';
import { withClient } from '@dip-ledger/db/testing';
import type { MailMessage } from '../../src/mail/mail.service.js';
import { bootApp, client, PASSWORD, signIn, type ApiClient } from '../support/world.js';

const { adminUrl } = inject('testDatabase');
let app: INestApplication;
let baseUrl: string;
let mail: MailMessage[];
let owner: ApiClient;
let tenantId: string;

beforeAll(async () => {
  ({ app, baseUrl, mail } = await bootApp());
  const web = client(baseUrl);
  const email = `setup-${randomUUID().slice(0, 8)}@example.com`;
  const started = await web.post('/sign-up', {
    name: 'Amaka Obi',
    email,
    phone: '+2348031234567',
    password: PASSWORD,
    businessName: 'Obi Fuels Ltd',
    stationCount: 1,
  });
  const { signUpId } = (await started.json()) as { signUpId: string };
  const code = /\b(\d{6})\b/.exec(mail.find((each) => each.to === email)!.text)![1]!;
  const done = await web.post('/sign-up/verify', { signUpId, code });
  ({ tenantId } = (await done.json()) as { tenantId: string });
  owner = await signIn(baseUrl, email, tenantId);
});
afterAll(() => app?.close());

async function ok<T>(response: Response): Promise<T> {
  const text = await response.text();
  expect(response.status, text).toBeLessThan(300);
  return (text ? JSON.parse(text) : undefined) as T;
}
const progress = async () => ok<SetupProgress>(await owner.get('/setup/progress'));
const missing = async (key: SetupStepKey) =>
  (await progress()).steps.find((step) => step.key === key)!.missing;

it('ONB-03 each step is done once its records exist, with nothing ticked', async () => {
  const first = await progress();
  expect(first.open).toBe(true);
  expect(first.steps.filter((step) => step.done)).toEqual([]);
  expect(first.steps.every((step) => step.videoUrl === null)).toBe(true);

  await ok(await owner.patch('/settings', { rcNumber: 'RC 123', tin: '0011', address: '1 Road' }));
  expect(await missing('business')).toBeNull();

  const station = await ok<{ id: string }>(
    await owner.post('/stations', {
      name: 'Ikeja',
      code: 'IKJ',
      address: '1 Road',
      state: 'Lagos',
      lga: 'Ikeja',
      gps: null,
      nmdpraLicenceNo: null,
      recordingMode: 'per_transaction',
    }),
  );
  expect(await missing('stations')).toBeNull();

  const { products } = await ok<{ products: { id: string; presetKey: string | null }[] }>(
    await owner.get('/products'),
  );
  const productId = products[0]!.id;
  const tank = await ok<{ id: string }>(
    await owner.post(`/stations/${station.id}/tanks`, {
      name: 'Tank 1',
      productId,
      capacityMilli: '33000000',
      lowLevel: null,
      deadStockMilli: '0',
    }),
  );
  expect(await missing('tanks')).toBe('1 tank without a dip chart');
  await ok(
    await owner.request('PUT', `/tanks/${tank.id}/calibration`, {
      rows: [
        { dipMm: 0, volumeMilli: '0' },
        { dipMm: 2000, volumeMilli: '33000000' },
      ],
    }),
  );
  expect(await missing('tanks')).toBeNull();

  await ok(
    await owner.post(`/stations/${station.id}/pumps`, {
      name: 'Pump 1',
      nozzles: [{ name: 'A', tankId: tank.id, startingMeter: '100' }],
    }),
  );
  expect(await missing('pumps')).toBeNull();

  expect(await missing('prices')).toBe('1 fuel price missing');
  await ok(
    await owner.post('/prices', { productId, unitId: null, stationIds: null, priceKobo: '95000' }),
  );
  expect(await missing('prices')).toBeNull();

  await ok(
    await owner.post('/staff/invitations', {
      name: 'Bola',
      roles: [{ role: 'pump_attendant', stationId: station.id }],
    }),
  );
  expect(await missing('staff')).toBeNull();
  expect(await missing('devices')).toBe('No phone registered yet');

  // Archiving the tank opens its step again: nothing was ticked.
  await withClient(adminUrl, (c) =>
    c.query('UPDATE tanks SET archived_at = now() WHERE id = $1', [tank.id]),
  );
  expect(await missing('tanks')).toBe('1 station without a tank');
});

it('ONB-04 a step can be put away and brought back, and both are audited', async () => {
  const away = await ok<SetupProgress>(
    await owner.post('/setup/dismiss', { step: 'catalogue', dismissed: true }),
  );
  expect(away.steps.find((step) => step.key === 'catalogue')).toMatchObject({
    done: false,
    dismissed: true,
  });
  // A second press changes nothing and writes nothing.
  await ok(await owner.post('/setup/dismiss', { step: 'catalogue', dismissed: true }));
  const back = await ok<SetupProgress>(
    await owner.post('/setup/dismiss', { step: 'catalogue', dismissed: false }),
  );
  expect(back.steps.find((step) => step.key === 'catalogue')!.dismissed).toBe(false);
  const { rows } = await withClient(adminUrl, (c) =>
    c.query(
      `SELECT action FROM audit_log WHERE tenant_id = $1 AND action LIKE 'setup.%' ORDER BY server_at`,
      [tenantId],
    ),
  );
  expect(rows).toEqual([{ action: 'setup.step_dismiss' }, { action: 'setup.step_restore' }]);
  expect((await owner.post('/setup/dismiss', { step: 'nothing', dismissed: true })).status).toBe(
    400,
  );
});
