// Starts SeaweedFS with all of its own ports on loopback, and opens the S3 port alone (ADR 0035). SeaweedFS binds the
// S3 port and the S3 server's gRPC port to one address, and no gRPC port may be open, so this listens in its place and
// passes the bytes on as they are.
import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';

const env = (name) => {
  if (!process.env[name]) throw new Error(`${name} is not set`);
  return process.env[name];
};
const INSIDE = 8333;
const OPEN = 9000;
const bucket = process.env.S3_BUCKET;
if (bucket && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket))
  throw new Error(`S3_BUCKET is no bucket name: ${bucket}`);

// One user, the API's. With S3_BUCKET it reaches that bucket and nothing else, and nobody can do more. Without it, on a PC
// and in CI, it may make buckets. There is no reading without a signature: that would need a user named "anonymous".
const actions = bucket
  ? ['Read', 'Write', 'List'].map((action) => `${action}:${bucket}`)
  : ['Admin', 'Read', 'Write', 'List'];
const users = '/tmp/s3.json';
writeFileSync(
  users,
  JSON.stringify({
    identities: [
      {
        name: 'dip-ledger-api',
        credentials: [
          { accessKey: env('S3_ACCESS_KEY_ID'), secretKey: env('S3_SECRET_ACCESS_KEY') },
        ],
        actions,
      },
    ],
  }),
  { mode: 0o600 },
);

const weed = spawn(
  'weed',
  [
    '-logtostderr=true',
    'server',
    '-dir=/data',
    '-ip=127.0.0.1',
    '-ip.bind=127.0.0.1',
    '-master.telemetry=false',
    // Small volumes, so that room of deleted files is won back in small steps.
    '-master.volumeSizeLimitMB=1024',
    '-volume.max=0',
    '-filer',
    '-s3',
    `-s3.port=${INSIDE}`,
    `-s3.config=${users}`,
    `-s3.allowedOrigins=${process.env.S3_CORS_ORIGINS || '*'}`,
    '-s3.port.iceberg=0',
    '-s3.port.lance=0',
  ],
  { stdio: 'inherit' },
);
weed.on('exit', (code, signal) => {
  console.error(`file store: SeaweedFS ended (${code ?? signal})`);
  process.exit(code || 1);
});
// It writes what it holds to the disk before it ends.
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => weed.kill('SIGTERM'));

const healthy = () =>
  fetch(`http://127.0.0.1:${INSIDE}/healthz`).then(
    (response) => response.ok,
    () => false,
  );
while (!(await healthy())) await new Promise((done) => setTimeout(done, 500));

/** SeaweedFS's own shell, over loopback. What is right already it leaves as it is. */
function shell(...commands) {
  const { stdout, stderr } = spawnSync('weed', ['shell', '-master=127.0.0.1:9333'], {
    input: `${commands.join('\n')}\n`,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return stdout + stderr;
}
// A file the API was told is stored must survive a power cut.
shell('fs.configure -locationPrefix=/buckets/ -fsync -apply');
if (!shell('fs.configure').includes('"fsync": true')) throw new Error('fsync could not be set');
if (bucket) {
  const has = () =>
    shell('s3.bucket.list')
      .split('\n')
      .some((line) => line.trim().startsWith(`${bucket}\t`));
  if (!has()) shell(`s3.bucket.create -name ${bucket}`);
  if (!has()) throw new Error(`The bucket ${bucket} could not be made`);
}

createServer((outside) => {
  const inside = connect(INSIDE, '127.0.0.1');
  const end = () => {
    outside.destroy();
    inside.destroy();
  };
  outside.on('error', end).on('close', end);
  inside.on('error', end).on('close', () => outside.end());
  outside.pipe(inside).pipe(outside);
}).listen(OPEN, '0.0.0.0', () => console.log(`file store: ready on ${OPEN}`));
