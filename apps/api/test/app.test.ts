import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';

let app: INestApplication;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication();
  await app.listen(0, '127.0.0.1');
});

afterAll(() => app?.close());

it('GET / says hello', async () => {
  const response = await fetch(await app.getUrl());
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('Hello from Dip Ledger api');
});
