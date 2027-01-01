import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConflictException, Controller, Get, Logger, Module, Param } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createTenantDatabase, sql, type TenantDatabase } from '@dip-ledger/db';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import {
  ReportingLogger,
  startErrorReports,
  stopErrorReports,
} from '../src/common/error-reports.js';
import { configureHttp, HTTP_OPTIONS } from '../src/common/http-app.js';

// NFR-13: a stand-in for GlitchTip that keeps what it is sent, byte for byte.

const TENANT = '0193f5d2-0000-4000-8000-000000000001';
let received: string[] = [];
let glitchtip: Server;
let app: NestExpressApplication;
let db: TenantDatabase;
let url: string;
const reports = () => startErrorReports('api');
let flush: () => Promise<void>;

@Controller('probe')
class ProbeController {
  @Get('boom/:who')
  boom(@Param('who') who: string): never {
    throw new TypeError(`Cannot pay ${who} ₦12,500 with password hunter2 at ade@example.com`);
  }
  @Get('database')
  async database(): Promise<void> {
    await db.withTenant({ tenantId: TENANT, userId: null }, (tx) =>
      tx.execute(sql`INSERT INTO stations (tenant_id, name) VALUES (${TENANT}, ${'Bisi Adeyemi'})`),
    );
  }
  @Get('refused')
  refused(): never {
    throw new ConflictException('This shift is closed');
  }
  @Get('logged')
  logged(): void {
    new Logger('BillingWorker').error(`Billing of ${TENANT}: Bisi owes 99000`);
    new Logger('BillingWorker').warn('tried again');
  }
}
@Module({ controllers: [ProbeController] })
class ProbeModule {}

beforeAll(async () => {
  db = createTenantDatabase(inject('testDatabase').appUrl);
  glitchtip = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      received.push(`${request.url}\n${Buffer.concat(parts).toString()}`);
      response.end('{}');
    });
  });
  await new Promise<void>((done) => glitchtip.listen(0, '127.0.0.1', done));
  vi.stubEnv(
    'GLITCHTIP_DSN',
    `http://public@127.0.0.1:${(glitchtip.address() as AddressInfo).port}/7`,
  );
  vi.stubEnv('RELEASE', 'abc1234');
  vi.stubEnv('APP_ENVIRONMENT', 'staging');
  const moduleRef = await Test.createTestingModule({ imports: [ProbeModule] }).compile();
  const logger = new ReportingLogger();
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  app = moduleRef.createNestApplication<NestExpressApplication>({ ...HTTP_OPTIONS, logger });
  configureHttp(app);
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
});
beforeEach(() => {
  received = [];
  const started = reports();
  flush = () => started.flush();
});
afterAll(async () => {
  stopErrorReports();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await app.close();
  await db.close();
  glitchtip.close();
});

const events = () =>
  received.map((body) => JSON.parse(body.trim().split('\n').at(-1)!) as Record<string, never>);

describe('NFR-13 errors of the API', () => {
  it('NFR-13 reports an error once, with release, route and place, and without what it quotes', async () => {
    const response = await fetch(`${url}/probe/boom/Bisi%20Adeyemi?phone=08031234567`, {
      headers: { authorization: 'Bearer secret-token', cookie: 'session=secret-cookie' },
    });
    expect(response.status).toBe(500);
    await flush();
    expect(received).toHaveLength(1);
    expect(received[0]).toContain('/api/7/envelope/');
    expect(received[0]).not.toMatch(
      /Bisi|Adeyemi|12,500|hunter2|ade@|example\.com|0803|secret|127\.0\.0\.1:\d+\/probe|user-agent/i,
    );
    expect(events()[0]).toMatchObject({
      release: 'abc1234',
      environment: 'staging',
      tags: { app: 'api', route: '/probe/boom/:who', method: 'GET', status: '500' },
      exception: { values: [{ type: 'TypeError' }] },
    });
    expect(received[0]).toContain('ProbeController.boom');
  });

  it('NFR-13 of a failed query it says the code and the table, never the values', async () => {
    expect((await fetch(`${url}/probe/database`)).status).toBe(500);
    await flush();
    expect(received).toHaveLength(1);
    expect(received[0]).not.toMatch(/Bisi|Adeyemi|INSERT INTO|params/i);
    expect(events()[0]).toMatchObject({ tags: { db_code: '23503', db_table: 'stations' } });
  });

  it('NFR-13 what the worker logs as an error is reported; a refusal and a warning are not', async () => {
    expect((await fetch(`${url}/probe/refused`)).status).toBe(409);
    await fetch(`${url}/probe/logged`);
    await flush();
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ tags: { logger: 'BillingWorker' } });
    expect(received[0]).not.toMatch(/Bisi|99000/);
  });

  it('NFR-13 without an address nothing is sent and every answer is the same', async () => {
    vi.stubEnv('GLITCHTIP_DSN', '');
    const off = startErrorReports('api');
    expect((await fetch(`${url}/probe/boom/x`)).status).toBe(500);
    await off.flush();
    vi.stubEnv('GLITCHTIP_DSN', 'not an address');
    vi.spyOn(console, 'error').mockReturnValue(undefined);
    const wrong = startErrorReports('api');
    expect((await fetch(`${url}/probe/boom/x`)).status).toBe(500);
    await wrong.flush();
    expect(received).toHaveLength(0);
  });

  it('NFR-13 GlitchTip away changes nothing for who asked', async () => {
    vi.stubEnv('GLITCHTIP_DSN', 'http://public@127.0.0.1:1/7');
    const away = startErrorReports('api');
    expect((await fetch(`${url}/probe/boom/x`)).status).toBe(500);
    await away.flush();
    expect((await fetch(`${url}/probe/refused`)).status).toBe(409);
  });
});
