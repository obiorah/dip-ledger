// Runs a command with the root .env loaded, replacing {NAME} in its arguments with that variable.
// Used so that dev servers take their ports from .env:  node ../../scripts/with-env.mjs next dev --port {WEB_PORT}
// Variables already set in the environment win over .env, as with process.loadEnvFile.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = resolve(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
else console.warn('No .env found: copy .env.example to .env (pnpm infra:up does it for you).');

const [command, ...rawArgs] = process.argv.slice(2);
if (!command) {
  console.error('Usage: with-env.mjs <command> [args, with {VAR} placeholders]');
  process.exit(1);
}

const args = rawArgs.map((arg) =>
  arg.replace(/\{([A-Z0-9_]+)\}/g, (_, name) => {
    const value = process.env[name];
    if (value === undefined || value === '') {
      console.error(`${name} is not set. Add it to .env (see .env.example).`);
      process.exit(1);
    }
    return value;
  }),
);

// shell: true lets Windows find .cmd shims such as next.cmd and expo.cmd.
const child = spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
