import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Loads the repository's root .env for local scripts. Variables already set win, so CI and servers are unaffected. */
export function loadRootEnv(): void {
  const file = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(file)) process.loadEnvFile(file);
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Add it to .env (see .env.example).`);
  return value;
}
