// Runs the local Compose stack. Podman by default; set CONTAINER_ENGINE=docker to use Docker.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const engine = process.env.CONTAINER_ENGINE ?? 'podman';
const commands = {
  up: ['up', '--detach', '--wait'],
  down: ['--profile', 'sync', 'down'], // keeps the data volumes
  // PowerSync (DEV-02) waits for `pnpm db:migrate`, so it starts on its own.
  sync: ['--profile', 'sync', 'up', '--detach', '--wait', 'powersync'],
  ps: ['ps'],
  logs: ['logs', '--follow'],
};

const command = commands[process.argv[2]];
if (!command) {
  console.error(`Usage: infra.mjs <${Object.keys(commands).join('|')}>`);
  process.exit(1);
}

if (!existsSync(resolve(root, '.env'))) {
  copyFileSync(resolve(root, '.env.example'), resolve(root, '.env'));
  console.log('Created .env from .env.example');
}

checkEnv();

if (spawnSync(engine, ['info'], { stdio: 'ignore' }).status !== 0) {
  console.error(`Can't reach ${engine}. Is it installed and running?`);
  if (engine === 'podman') console.error('On Windows or macOS run: podman machine start');
  process.exit(1);
}

const result = spawnSync(
  engine,
  ['compose', '--env-file', '.env', '--file', 'infra/docker-compose.yml', ...command],
  { cwd: root, stdio: 'inherit', env: { ...process.env, ...apiHostEnv() } },
);
process.exit(result.status ?? 1);

// PowerSync fetches the API's JWKS from the host as api-host. Compose maps that to host-gateway,
// but on Podman for Windows host-gateway is the Podman VM, not Windows. There the VM's default
// route is Windows, and its address changes when WSL restarts, so look it up each time. Just after
// `podman machine start` the VM may not have its route yet, so wait for it, and stop loudly if it
// never comes: PowerSync started with the wrong address refuses every phone (401).
function apiHostEnv() {
  if (process.argv[2] !== 'sync' || engine !== 'podman' || process.platform !== 'win32') return {};
  if (process.env.SYNC_API_HOST_IP) return {};
  const tries = 10;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    // From the temp folder: on Windows `podman machine ssh` leaves a file named NUL in its cwd.
    const route = spawnSync(engine, ['machine', 'ssh', 'ip route show default'], {
      cwd: tmpdir(),
      encoding: 'utf8',
    });
    const ip = /default via (\d+\.\d+\.\d+\.\d+)/.exec(route.stdout ?? '')?.[1];
    if (ip) {
      if (attempt > 1) console.log(`Found the Windows address from the Podman VM: ${ip}`);
      return { SYNC_API_HOST_IP: ip };
    }
    if (attempt < tries) {
      console.log(`Waiting for the Podman VM's network (${attempt}/${tries})...`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
    }
  }
  console.error(
    [
      '',
      '*** PowerSync was NOT started. ***',
      "Couldn't find the Windows address from the Podman VM after 30 seconds, so PowerSync",
      'could not reach the API and every phone would be refused.',
      'Check that the Podman machine is running, then run `pnpm sync:up` again, or set',
      'SYNC_API_HOST_IP to the Windows address as the Podman VM sees it.',
      '',
    ].join('\n'),
  );
  process.exit(1);
}

// Warns, without stopping, when .env has drifted from .env.example: a key is missing, or a URL
// still uses a different port from its *_PORT setting (both set the same port, see .env.example).
function checkEnv() {
  const example = parseEnv(readFileSync(resolve(root, '.env.example'), 'utf8'));
  const env = parseEnv(readFileSync(resolve(root, '.env'), 'utf8'));
  const missing = Object.keys(example).filter((key) => !(key in env));
  if (missing.length > 0) {
    console.warn(`.env is missing ${missing.join(', ')}. Copy them from .env.example.`);
  }
  const urlPorts = {
    DATABASE_ADMIN_URL: 'POSTGRES_PORT',
    DATABASE_OWNER_URL: 'POSTGRES_PORT',
    DATABASE_URL: 'POSTGRES_PORT',
    REDIS_URL: 'REDIS_PORT',
    S3_ENDPOINT: 'FILE_STORE_PORT',
    SMTP_URL: 'MAILPIT_SMTP_PORT',
    DATABASE_REPLICATION_URL: 'POSTGRES_PORT',
    SYNC_STORAGE_DATABASE_URL: 'POSTGRES_PORT',
    TEST_DATABASE_ADMIN_URL: 'POSTGRES_TEST_PORT',
    TEST_DATABASE_OWNER_URL: 'POSTGRES_TEST_PORT',
    TEST_DATABASE_URL: 'POSTGRES_TEST_PORT',
    SYNC_URL: 'POWERSYNC_PORT',
  };
  for (const [urlKey, portKey] of Object.entries(urlPorts)) {
    if (!env[urlKey] || !env[portKey]) continue;
    const port = URL.canParse(env[urlKey]) ? new URL(env[urlKey]).port : '';
    if (port !== env[portKey]) {
      console.warn(
        `.env: ${urlKey} uses port ${port || '(none)'} but ${portKey} is ${env[portKey]}.`,
      );
    }
  }
}
