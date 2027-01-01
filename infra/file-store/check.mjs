// CI (ADR 0035): what the file store must refuse, tried from another container of the running kit, in the API's container:
//   echo 's3.bucket.create -name other' | docker compose exec -T files weed shell -master=127.0.0.1:9333
//   docker compose exec -T api node --input-type=module - < infra/file-store/check.mjs          (infra/dokploy)
//   docker compose exec -T -e AGAIN=1 api node --input-type=module - < infra/file-store/check.mjs   after the store was killed
import { connect } from 'node:net';
import process from 'node:process';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const { S3_BUCKET: Bucket, APP_ENVIRONMENT, APP_URL, ADMIN_URL } = process.env;
const host = `${APP_ENVIRONMENT}-files`;
const endpoint = `http://${host}:9000`;
const user = (accessKeyId, secretAccessKey) =>
  new S3Client({
    endpoint,
    region: 'us-east-1',
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId, secretAccessKey },
  });
const api = user(process.env.S3_ACCESS_KEY_ID, process.env.S3_SECRET_ACCESS_KEY);
let failed = 0;
const check = (name, got, wanted) => {
  const right = JSON.stringify(got) === JSON.stringify(wanted);
  if (!right) failed += 1;
  console.log(right ? `ok    ${name}` : `FAIL  ${name}: ${JSON.stringify(got)}`);
};
const status = (command, client = api) =>
  client.send(command).then(
    (done) => done.$metadata.httpStatusCode,
    (error) => error.$metadata?.httpStatusCode ?? String(error),
  );
const ask = async (url, init) => (await fetch(url, init)).status;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const kept = Array.from({ length: 20 }, (_, n) => ({
  Key: `check/kept-${n}`,
  Body: Buffer.alloc(300_000, n + 1),
}));

if (process.env.AGAIN) {
  for (const { Key, Body } of kept) {
    const found = await api.send(new GetObjectCommand({ Bucket, Key }));
    if (!Body.equals(await found.Body.transformToByteArray())) check(Key, 'changed', 'the same');
    await api.send(new DeleteObjectCommand({ Bucket, Key }));
  }
  check('every file is still there after a hard stop', kept.length, 20);
  process.exit(failed ? 1 : 0);
}

// The master, the volume, the filer, all gRPC ports: none may answer from outside the container.
const answers = (port) =>
  new Promise((done) => {
    const socket = connect({ host, port, timeout: 2000 });
    const end = (open) => () => {
      socket.destroy();
      done(open);
    };
    socket.on('connect', end(true)).on('error', end(false)).on('timeout', end(false));
  });
const open = [];
for (let port = 1; port < 65_536; port += 500) {
  const some = Array.from({ length: Math.min(500, 65_536 - port) }, (_, n) => port + n);
  const found = await Promise.all(some.map(answers));
  open.push(...some.filter((_, n) => found[n]));
}
check('only port 9000 is open', open, [9000]);

const sized = (Key, expiresIn = 300) =>
  getSignedUrl(
    api,
    new PutObjectCommand({ Bucket, Key, ContentType: 'image/jpeg', ContentLength: 1000 }),
    { expiresIn, signableHeaders: new Set(['content-type', 'content-length']) },
  );
const upload = (url, size = 1000, type = 'image/jpeg') =>
  ask(url, { method: 'PUT', body: new Uint8Array(size), headers: { 'content-type': type } });
const late = [
  await sized('check/late', 1),
  await getSignedUrl(api, new GetObjectCommand({ Bucket, Key: 'check/a' }), { expiresIn: 1 }),
];
check('a signed upload', await upload(await sized('check/a')), 200);
const refused = await sized('check/b');
check('a longer file', await upload(refused, 1001), 403);
check('a shorter file', await upload(refused, 999), 403);
check('another content type', await upload(refused, 1000, 'image/png'), 403);
check(
  'nothing of them is stored',
  await status(new HeadObjectCommand({ Bucket, Key: 'check/b' })),
  404,
);
await sleep(2500);
check('an expired link', [await upload(late[0]), await ask(late[1])], [403, 403]);
const link = await getSignedUrl(api, new GetObjectCommand({ Bucket, Key: 'check/a' }));
check('a signed download', await ask(link), 200);
check('the link for another file', await ask(link.replace('check/a', 'check/b')), 403);
check(
  'a part of a file',
  await status(new GetObjectCommand({ Bucket, Key: 'check/a', Range: 'bytes=0-11' })),
  206,
);

const file = `${endpoint}/${Bucket}/check/a`;
check('without a signature: read', await ask(file), 403);
check('without a signature: write', await ask(file, { method: 'PUT', body: 'x' }), 403);
check('without a signature: delete', await ask(file, { method: 'DELETE' }), 403);
check('without a signature: list', await ask(`${endpoint}/${Bucket}`), 403);
const form = { 'content-type': 'application/x-www-form-urlencoded' };
const body = 'Action=CreateUser&UserName=x&Version=2010-05-08';
// 400, as its token service answers there; a signed one of the API's user gets 403.
check(
  'without a signature: make a user',
  (await ask(endpoint, { method: 'POST', headers: form, body })) >= 400,
  true,
);
check(
  'with a wrong key',
  await status(
    new HeadObjectCommand({ Bucket, Key: 'check/a' }),
    user(process.env.S3_ACCESS_KEY_ID, 'no'),
  ),
  403,
);
check('another bucket: make', await status(new CreateBucketCommand({ Bucket: 'other' })), 403);
check(
  'another bucket: write',
  await status(new PutObjectCommand({ Bucket: 'other', Key: 'x', Body: 'x' })),
  403,
);
check(
  'another bucket: read',
  await status(new GetObjectCommand({ Bucket: 'other', Key: 'x' })),
  403,
);
check('another bucket: list', await status(new ListObjectsV2Command({ Bucket: 'other' })), 403);

const allowed = async (origin) => {
  const ahead = {
    origin,
    'access-control-request-method': 'PUT',
    'access-control-request-headers': 'content-type',
  };
  const answers = [
    await fetch(link, { headers: { origin } }),
    await fetch(link, { method: 'OPTIONS', headers: ahead }),
  ];
  return answers.map((answer) => answer.headers.get('access-control-allow-origin'));
};
for (const site of [APP_URL, ADMIN_URL])
  check(`a page of ${site}`, await allowed(site), [site, site]);
check('a page of another site', await allowed('https://evil.example'), [null, null]);

await api.send(new DeleteObjectCommand({ Bucket, Key: 'check/a' }));
for (const each of kept) await api.send(new PutObjectCommand({ Bucket, ...each }));
process.exit(failed ? 1 : 0);
