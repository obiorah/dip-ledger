// Runs the local Compose stack. Podman by default; set CONTAINER_ENGINE=docker to use Docker.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const engine = process.env.CONTAINER_ENGINE ?? 'podman';
const commands = {
  up: ['up', '--detach', '--wait'],
  down: ['down'], // keeps the data volumes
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

if (spawnSync(engine, ['info'], { stdio: 'ignore' }).status !== 0) {
  console.error(`Can't reach ${engine}. Is it installed and running?`);
  if (engine === 'podman') console.error('On Windows or macOS run: podman machine start');
  process.exit(1);
}

const result = spawnSync(
  engine,
  ['compose', '--env-file', '.env', '--file', 'infra/docker-compose.yml', ...command],
  { cwd: root, stdio: 'inherit' },
);
process.exit(result.status ?? 1);
