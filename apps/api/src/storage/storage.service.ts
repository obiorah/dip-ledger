import type { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

// The one place the API talks to object storage. It uses only the S3 API, configured from env,
// so another provider than SeaweedFS (ADR 0035) is a settings change, not a code change.
// Never call provider-specific APIs here or anywhere else.

export interface StorageConfig {
  endpoint: string | undefined;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  autoCreateBucket: boolean;
}

export function storageConfigFromEnv(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set. Add it to .env (see .env.example).`);
    return value;
  };
  return {
    // Unset means the provider's default AWS endpoint for the region.
    endpoint: env.S3_ENDPOINT || undefined,
    region: required('S3_REGION'),
    bucket: required('S3_BUCKET'),
    accessKeyId: required('S3_ACCESS_KEY_ID'),
    secretAccessKey: required('S3_SECRET_ACCESS_KEY'),
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
    autoCreateBucket: env.S3_AUTO_CREATE_BUCKET === 'true',
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Relative object paths inside a tenant's prefix, e.g. "deliveries/2026-12-15/waybill.jpg".
const OBJECT_PATH = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._\-/]{0,511}$/;

/** What a browser may show, by the ending of its path. */
const SHOWN_AS: Partial<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

@Injectable()
export class StorageService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: S3Client;

  constructor(private readonly config: StorageConfig) {
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      // ADR 0035: otherwise every upload link carries the checksum of an empty file, and a store that checks it refuses
      // the real one.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    });
  }

  async onModuleInit(): Promise<void> {
    if (this.config.autoCreateBucket) await this.ensureBucket();
  }

  onModuleDestroy(): void {
    this.client.destroy();
  }

  /**
   * Every object lives under its tenant's id, so one tenant's key can never name another's object.
   * Callers pass the tenant from the request context, never from user input.
   */
  objectKey(tenantId: string, path: string): string {
    if (!UUID.test(tenantId)) throw new Error('Storage keys need a tenant id (uuid).');
    if (!OBJECT_PATH.test(path)) throw new Error(`Invalid object path: ${path}`);
    return `${tenantId.toLowerCase()}/${path}`;
  }

  async put(tenantId: string, path: string, body: Uint8Array | string, contentType: string) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: this.objectKey(tenantId, path),
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async get(tenantId: string, path: string): Promise<Uint8Array> {
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: this.config.bucket, Key: this.objectKey(tenantId, path) }),
    );
    if (!result.Body) throw new Error(`Empty object: ${path}`);
    return result.Body.transformToByteArray();
  }

  /** NFR-08: an object too big to hold in memory, sent in parts as it is made. A broken stream leaves nothing behind. */
  async putStream(tenantId: string, path: string, body: Readable, contentType: string) {
    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.config.bucket,
        Key: this.objectKey(tenantId, path),
        Body: body,
        ContentType: contentType,
      },
      // At most 10,000 parts, so 160 GB; two at a time in memory.
      partSize: 16 * 1024 * 1024,
      queueSize: 2,
    });
    try {
      await upload.done();
    } finally {
      body.destroy();
    }
  }

  async getStream(tenantId: string, path: string): Promise<Readable> {
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: this.config.bucket, Key: this.objectKey(tenantId, path) }),
    );
    if (!result.Body) throw new Error(`Empty object: ${path}`);
    return result.Body as Readable;
  }

  /** NFR-08: the path of every file of one tenant, which are the objects under its id and no others. */
  async *paths(tenantId: string): AsyncGenerator<string> {
    const prefix = this.objectKey(tenantId, 'x').slice(0, -1);
    let ContinuationToken: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.config.bucket, Prefix: prefix, ContinuationToken }),
      );
      for (const { Key } of page.Contents ?? []) if (Key) yield Key.slice(prefix.length);
      ContinuationToken = page.NextContinuationToken;
    } while (ContinuationToken);
  }

  /** An object of at most `maxBytes`, or null when it is larger. Gives up after `timeoutMs`. */
  async getSmall(
    tenantId: string,
    path: string,
    maxBytes: number,
    timeoutMs: number,
  ): Promise<Uint8Array | null> {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: this.objectKey(tenantId, path),
        Range: `bytes=0-${maxBytes}`,
      }),
      { abortSignal: AbortSignal.timeout(timeoutMs) },
    );
    const bytes = result.Body ? await result.Body.transformToByteArray() : new Uint8Array();
    return bytes.length > maxBytes ? null : bytes;
  }

  /** RPT-12: takes one object away for good. One that is not there is no error. Never for a record's own file. */
  async remove(tenantId: string, path: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.config.bucket, Key: this.objectKey(tenantId, path) }),
    );
  }

  /** ONB-05 (ADR 0034): every file of a business made of sample data, once its rows are gone. Never for a real one. */
  async removeAll(tenantId: string): Promise<void> {
    const prefix = this.objectKey(tenantId, 'x').slice(0, -1);
    for (;;) {
      const { Contents: found = [] } = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.config.bucket, Prefix: prefix }),
      );
      if (found.length === 0) return;
      for (const { Key } of found)
        await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key }));
    }
  }

  /**
   * A short-lived URL to download one object; files are only ever served this way. With `saveAs` (letters,
   * digits, dots and hyphens) the browser saves it under that name. NFR-04: the browser is told the type we know from
   * the path, not the one the file was sent with, and saves whatever is no picture or PDF.
   */
  presignGet(
    tenantId: string,
    path: string,
    expiresInSeconds = 300,
    saveAs?: string,
  ): Promise<string> {
    const type = SHOWN_AS[path.split('.').pop()!.toLowerCase()];
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: this.objectKey(tenantId, path),
        ResponseContentType: type ?? 'application/octet-stream',
        ...(saveAs
          ? { ResponseContentDisposition: `attachment; filename="${saveAs}"` }
          : type
            ? {}
            : { ResponseContentDisposition: 'attachment' }),
      }),
      { expiresIn: expiresInSeconds },
    );
  }

  /** NFR-22: an object's size in bytes, or null when there is none. */
  async size(tenantId: string, path: string): Promise<number | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: this.objectKey(tenantId, path) }),
      );
      return result.ContentLength ?? 0;
    } catch (error) {
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)
        return null;
      throw error;
    }
  }

  /** The first `count` bytes of an object, to check what kind of file it is. */
  async firstBytes(tenantId: string, path: string, count: number): Promise<Uint8Array> {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: this.objectKey(tenantId, path),
        Range: `bytes=0-${count - 1}`,
      }),
    );
    return result.Body ? result.Body.transformToByteArray() : new Uint8Array();
  }

  /**
   * NFR-22: a short-lived URL to upload one object of exactly `contentLength` bytes, so a file larger than
   * was checked against the plan's storage is refused by the store itself.
   */
  presignSizedPut(
    tenantId: string,
    path: string,
    contentType: string,
    contentLength: number,
    expiresInSeconds = 300,
  ): Promise<string> {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: this.objectKey(tenantId, path),
        ContentType: contentType,
        ContentLength: contentLength,
      }),
      { expiresIn: expiresInSeconds, signableHeaders: new Set(['content-type', 'content-length']) },
    );
  }

  /** A short-lived URL to upload one object with the given content type. */
  presignPut(
    tenantId: string,
    path: string,
    contentType: string,
    expiresInSeconds = 300,
  ): Promise<string> {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: this.objectKey(tenantId, path),
        ContentType: contentType,
      }),
      // Without it the address takes a file of any type.
      { expiresIn: expiresInSeconds, signableHeaders: new Set(['content-type']) },
    );
  }

  /** Local development only (S3_AUTO_CREATE_BUCKET): creates the bucket with the plain S3 call. */
  private async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.config.bucket }));
      return;
    } catch (error) {
      if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 404) {
        throw error;
      }
    }
    try {
      await this.client.send(new CreateBucketCommand({ Bucket: this.config.bucket }));
    } catch (error) {
      // Another process starting at the same time (a second API, or a parallel test file) may
      // have created it between our check and our create: that's the state we wanted.
      if (error instanceof S3ServiceException && error.name === 'BucketAlreadyOwnedByYou') return;
      // SeaweedFS now and then says "no such bucket" instead to the one that comes second. So look once more.
      if (!(error instanceof S3ServiceException && error.name === 'NoSuchBucket')) throw error;
      await this.client.send(new HeadBucketCommand({ Bucket: this.config.bucket }));
      return;
    }
    this.logger.log(`Created bucket ${this.config.bucket}`);
  }
}
