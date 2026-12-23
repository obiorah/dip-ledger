// Runs the apps for a demo or rehearsal from production builds: no file watching, so nothing restarts mid-shift.
//   pnpm demo:build   builds the API, worker and web app (stop `pnpm dev` first: it uses the same dist folders)
//   pnpm demo:start   starts the API, worker, web app (next start) and Metro for the station dev client, in the background
//   pnpm demo:check   shows whether each one answers
//   pnpm demo:stop    stops only the processes demo:start started (their PIDs are in .demo/pids.json)
// Logs go to .demo/<name>.log. Ports and URLs come from .env, as for `pnpm dev`.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = resolve(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const env = (name) => {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is not set. Add it to .env (see .env.example).`);
    process.exit(1);
  }
  return value;
};

const stateDir = resolve(root, '.demo');
const pidFile = resolve(stateDir, 'pids.json');
const isWindows = process.platform === 'win32';

const apps = [
  {
    name: 'api',
    cwd: 'apps/api',
    args: ['dist/main.js'],
    probe: () => `${env('API_URL')}/sync/jwks`,
  },
  { name: 'worker', cwd: 'apps/worker', args: ['dist/main.js'] },
  {
    name: 'web',
    cwd: 'apps/web',
    args: ['node_modules/next/dist/bin/next', 'start', '--port', env('WEB_PORT')],
    probe: () => `${env('APP_URL')}/sign-in`,
  },
  {
    name: 'metro',
    cwd: 'apps/station',
    args: ['node_modules/expo/bin/cli', 'start', '--port', env('METRO_PORT')],
    // With no terminal, Expo stops at "Starting Metro Bundler". CI=1 starts it (without file watching).
    env: { CI: '1' },
    probe: () => `http://localhost:${env('METRO_PORT')}/status`,
  },
];
// Not started here, but the station app needs it: `pnpm sync:up`.
const powersync = { name: 'powersync', probe: () => `${env('SYNC_URL')}/probes/liveness` };

async function answers(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' });
    return res.status < 500;
  } catch {
    return false;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPids() {
  return existsSync(pidFile) ? JSON.parse(readFileSync(pidFile, 'utf8')) : {};
}

function build() {
  // .env is loaded above, and turbo.json passes API_URL to the build: the web app builds it into its client bundle.
  const res = spawnSync(
    'pnpm',
    ['exec', 'turbo', 'run', 'build', '--filter=api', '--filter=worker', '--filter=web'],
    {
      cwd: root,
      stdio: 'inherit',
      shell: isWindows,
    },
  );
  process.exit(res.status ?? 1);
}

async function start() {
  const running = Object.entries(readPids()).filter(([, pid]) => alive(pid));
  if (running.length) {
    console.error(
      `Already running (${running.map(([n]) => n).join(', ')}). Run pnpm demo:stop first.`,
    );
    process.exit(1);
  }
  for (const app of apps) {
    if (!existsSync(resolve(root, app.cwd, app.args[0]))) {
      console.error(`${app.cwd}/${app.args[0]} is missing. Run pnpm demo:build first.`);
      process.exit(1);
    }
    if (app.probe && (await answers(app.probe()))) {
      console.error(`Something already answers at ${app.probe()}. Stop pnpm dev (Ctrl+C) first.`);
      process.exit(1);
    }
  }
  if (webBuildMissing()) {
    console.error('apps/web has no production build. Run pnpm demo:build first.');
    process.exit(1);
  }
  mkdirSync(stateDir, { recursive: true });
  const pids = {};
  for (const app of apps) {
    const log = openSync(resolve(stateDir, `${app.name}.log`), 'w');
    const child = spawn(process.execPath, app.args, {
      cwd: resolve(root, app.cwd),
      env: { ...process.env, ...app.env },
      stdio: ['ignore', log, log],
      detached: true,
      windowsHide: true,
    });
    child.unref();
    pids[app.name] = child.pid;
  }
  writeFileSync(pidFile, `${JSON.stringify(pids, null, 2)}\n`);
  console.log('Started. Waiting for each to answer (Metro can take a minute)...');
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if ((await status(false)).every((s) => s.ok)) return status(true);
    await new Promise((r) => setTimeout(r, 2000));
  }
  await status(true);
  console.error('Not everything came up in 3 minutes: see the logs in .demo/.');
  process.exit(1);
}

function webBuildMissing() {
  return !existsSync(resolve(root, 'apps/web/.next/BUILD_ID'));
}

async function status(print) {
  const pids = readPids();
  const rows = [];
  for (const app of apps) {
    const pid = pids[app.name];
    const up = pid !== undefined && alive(pid);
    const ok = up && (!app.probe || (await answers(app.probe())));
    rows.push({
      name: app.name,
      ok,
      detail: `${pid ? `pid ${pid}` : 'not started'}${app.probe ? `, ${app.probe()}` : ''}`,
    });
  }
  rows.push({
    name: powersync.name,
    ok: await answers(powersync.probe()),
    detail: `${powersync.probe()} (pnpm sync:up)`,
  });
  if (print)
    for (const r of rows) console.log(`${r.ok ? 'up  ' : 'DOWN'}  ${r.name.padEnd(9)} ${r.detail}`);
  return rows;
}

async function check() {
  const rows = await status(true);
  process.exit(rows.every((r) => r.ok) ? 0 : 1);
}

function stop() {
  const pids = readPids();
  for (const [name, pid] of Object.entries(pids)) {
    if (!alive(pid)) continue;
    // Only the process trees demo:start started: other projects on this machine are left alone.
    if (isWindows) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGTERM');
    console.log(`stopped ${name} (pid ${pid})`);
  }
  rmSync(pidFile, { force: true });
}

const commands = { build, start, check, stop };
const command = commands[process.argv[2]];
if (!command) {
  console.error('Usage: node scripts/demo.mjs build|start|check|stop');
  process.exit(1);
}
await command();
