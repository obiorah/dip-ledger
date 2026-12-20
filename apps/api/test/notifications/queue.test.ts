// NOT-01: the queue between the API and the worker, on a real Redis. Everywhere else jobs are captured.
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { DeliveryService } from '../../src/notifications/delivery.service.js';
import { JobQueue } from '../../src/notifications/job-queue.js';
import { LiveBus, type InboxChanged } from '../../src/notifications/live-bus.js';
import { JobsModule } from '../../src/worker.module.js';

let worker: TestingModule;
const delivered: string[] = [];
const checked: string[] = [];

beforeAll(async () => {
  process.env.JOBS_CAPTURE = 'false';
  // A database of its own in Redis, so a worker running for development takes none of these jobs.
  const redis = new URL(process.env.REDIS_URL!);
  redis.pathname = '/15';
  process.env.REDIS_URL = redis.href;
  worker = await Test.createTestingModule({ imports: [JobsModule] }).compile();
  const delivery = worker.get(DeliveryService);
  vi.spyOn(delivery, 'deliver').mockImplementation((tenantId) => {
    delivered.push(tenantId);
    return Promise.resolve();
  });
  vi.spyOn(delivery, 'check').mockImplementation((tenantId) => {
    checked.push(tenantId);
    return Promise.resolve();
  });
  await worker.init();
});
afterAll(async () => {
  await worker?.close();
  process.env.JOBS_CAPTURE = 'true';
});

it('NOT-01 the worker runs each job the API adds, for its tenant', async () => {
  const jobs = worker.get(JobQueue);
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  // The connection opens with the process; an add before that fails at once and is logged.
  await vi.waitFor(
    () => {
      if (!delivered.includes(a)) jobs.add({ name: 'deliver', tenantId: a });
      expect(delivered).toContain(a);
    },
    { timeout: 20_000, interval: 500 },
  );
  jobs.add({ name: 'check', tenantId: b, id: `check-${b}` });
  jobs.add({ name: 'check', tenantId: c, id: `check-${c}`, delayMs: 1500 });
  await vi.waitFor(() => expect(checked).toContain(b), { timeout: 20_000 });
  expect(checked).not.toContain(c);
  await vi.waitFor(() => expect(checked).toContain(c), { timeout: 20_000 });
});

it('NOT-01 a changed inbox is told across processes', async () => {
  const bus = worker.get(LiveBus);
  const heard: InboxChanged[] = [];
  bus.subscribe((change) => heard.push(change));
  const change = { tenantId: randomUUID(), userId: randomUUID() };
  await vi.waitFor(
    async () => {
      await bus.publish(change);
      expect(heard).toContainEqual(change);
    },
    { timeout: 20_000, interval: 500 },
  );
});
