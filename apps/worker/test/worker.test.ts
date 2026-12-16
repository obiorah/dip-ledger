import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { expect, it, vi } from 'vitest';
import { WorkerModule } from '../src/worker.module.js';

it('says hello on boot', async () => {
  const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  await moduleRef.init();
  expect(log).toHaveBeenCalledWith('Hello from Dip Ledger worker');
  await moduleRef.close();
});
