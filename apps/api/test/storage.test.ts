// The storage module against a real S3 API (SeaweedFS, ADR 0035, here and in CI).
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DeleteBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StorageService, storageConfigFromEnv } from '../src/storage/storage.service.js';

let storage: StorageService;

beforeAll(async () => {
  storage = new StorageService({ ...storageConfigFromEnv(), autoCreateBucket: true });
  await storage.onModuleInit();
});
afterAll(() => storage?.onModuleDestroy());

describe('storage', () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();

  it('stores and reads back an object under the tenant prefix', async () => {
    await storage.put(tenantA, 'notes/hello.txt', 'hello', 'text/plain');
    expect(new TextDecoder().decode(await storage.get(tenantA, 'notes/hello.txt'))).toBe('hello');
    expect(storage.objectKey(tenantA, 'notes/hello.txt')).toBe(`${tenantA}/notes/hello.txt`);
  });

  it("can't read one tenant's object through another tenant", async () => {
    await storage.put(tenantA, 'private/waybill.txt', 'A only', 'text/plain');
    await expect(storage.get(tenantB, 'private/waybill.txt')).rejects.toThrow();
  });

  it('uploads and downloads through presigned URLs', async () => {
    const put = await storage.presignPut(tenantA, 'photos/pump.jpg', 'image/jpeg');
    const upload = await fetch(put, {
      method: 'PUT',
      headers: { 'content-type': 'image/jpeg' },
      body: new Uint8Array([0xff, 0xd8, 0xff]),
    });
    expect(upload.status).toBe(200);
    const download = await fetch(await storage.presignGet(tenantA, 'photos/pump.jpg'));
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('image/jpeg');
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(
      new Uint8Array([0xff, 0xd8, 0xff]),
    );
  });

  it('NFR-22 a sized upload link takes that size and type only, and no link works once it is over', async () => {
    const put = async (url: string, size: number, type = 'image/jpeg') =>
      (
        await fetch(url, {
          method: 'PUT',
          headers: { 'content-type': type },
          body: new Uint8Array(size),
        })
      ).status;
    const url = await storage.presignSizedPut(tenantA, 'photos/sized.jpg', 'image/jpeg', 1000);
    // ADR 0035: the library would put the checksum of an empty file here, and the store refuses the real one.
    expect(url.toLowerCase()).not.toContain('checksum');
    expect(await put(url, 1001)).toBe(403);
    expect(await put(url, 999)).toBe(403);
    expect(await put(url, 1000, 'image/png')).toBe(403);
    expect(await storage.size(tenantA, 'photos/sized.jpg')).toBeNull();
    expect(await put(url, 1000)).toBe(200);
    expect(await storage.size(tenantA, 'photos/sized.jpg')).toBe(1000);

    const late = await storage.presignSizedPut(tenantA, 'photos/late.jpg', 'image/jpeg', 1000, 1);
    const read = await storage.presignGet(tenantA, 'photos/sized.jpg', 1);
    await new Promise((done) => setTimeout(done, 2500));
    expect(await put(late, 1000)).toBe(403);
    expect((await fetch(read)).status).toBe(403);
    expect((await fetch(read.split('?')[0]!)).status).toBe(403);
  });

  it('NFR-04 a file is shown as the type we know it has, and saved when it is no picture or PDF', async () => {
    await storage.put(tenantA, 'photos/other.png', '<p>Hello</p>', 'text/html');
    const picture = await fetch(await storage.presignGet(tenantA, 'photos/other.png'));
    expect(picture.headers.get('content-type')).toBe('image/png');
    await storage.put(tenantA, 'notes/page.html', '<p>Hello</p>', 'text/html');
    const other = await fetch(await storage.presignGet(tenantA, 'notes/page.html'));
    expect(other.headers.get('content-type')).toBe('application/octet-stream');
    expect(other.headers.get('content-disposition')).toBe('attachment');
  });

  it('NFR-04 a link stops working after its time', async () => {
    await storage.put(tenantA, 'notes/short.pdf', 'x', 'application/pdf');
    const link = await storage.presignGet(tenantA, 'notes/short.pdf', 1);
    expect((await fetch(link)).status).toBe(200);
    await new Promise((done) => setTimeout(done, 2100));
    expect((await fetch(link)).status).toBe(403);
  });

  it('rejects keys that could escape the tenant prefix', () => {
    expect(() => storage.objectKey('not-a-uuid', 'a.txt')).toThrow();
    expect(() => storage.objectKey(tenantA, '../other/a.txt')).toThrow();
    expect(() => storage.objectKey(tenantA, '/abs.txt')).toThrow();
  });

  it('starts when another process creates the bucket at the same time', async () => {
    const config = { ...storageConfigFromEnv(), autoCreateBucket: true };
    const bucket = `dip-ledger-race-${randomUUID().slice(0, 8)}`;
    const services = [1, 2, 3].map(() => new StorageService({ ...config, bucket }));
    try {
      // All three find no bucket and try to create it; the ones that lose must still start.
      await Promise.all(services.map((service) => service.onModuleInit()));
    } finally {
      services.forEach((service) => service.onModuleDestroy());
      const client = new S3Client({
        endpoint: config.endpoint,
        region: config.region,
        forcePathStyle: config.forcePathStyle,
        credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      });
      await client.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => undefined);
      client.destroy();
    }
  });

  it('NFR-12 starts when SeaweedFS tells the second of two that the bucket is not there, and it is', async () => {
    let made = false;
    const store = createServer((request, response) => {
      if (request.method === 'HEAD') return response.writeHead(made ? 200 : 404).end();
      // The other process made it in between; this is what SeaweedFS 4.60 then answers about 1 time in 1,000.
      made = exists;
      response.writeHead(404, { 'content-type': 'application/xml' });
      response.end('<Error><Code>NoSuchBucket</Code><Message>Not there</Message></Error>');
    });
    let exists = true;
    await new Promise<void>((done) => store.listen(0, '127.0.0.1', done));
    const endpoint = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;
    const service = new StorageService({
      ...storageConfigFromEnv(),
      endpoint,
      autoCreateBucket: true,
    });
    try {
      await service.onModuleInit();
      // When it really is not there, the start still fails.
      [made, exists] = [false, false];
      await expect(service.onModuleInit()).rejects.toThrow();
    } finally {
      service.onModuleDestroy();
      store.close();
    }
  });
});
