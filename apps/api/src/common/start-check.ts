import { Buffer } from 'node:buffer';

// NFR-05: what has to be right before a server on the internet takes its first request. The values of .env.example are
// public, so a server that starts with one of them is open to everybody who can read this repository.

type Env = Readonly<Record<string, string | undefined>>;

export const ENVIRONMENTS = ['local', 'staging', 'production'] as const;

/** Passwords and keys as .env.example writes them, and as the templates in infra/dokploy mark a value to fill in. */
const PUBLIC_VALUE =
  /local-only|_local$|^(postgres|minioadmin|generate_me|change-?me|password)$|^<|>$/i;
const MIN_PASSWORD = 16;

const DATABASES = {
  DATABASE_URL: 'app_user',
  DATABASE_CONSOLE_URL: 'app_console',
  DATABASE_KEYS_URL: 'app_keys',
  DATABASE_ERASER_URL: 'app_sample_eraser',
} as const;
const PUBLIC_ADDRESSES = ['API_URL', 'APP_URL', 'ADMIN_URL', 'SYNC_URL', 'S3_ENDPOINT'] as const;
const ENCRYPTION_KEYS = ['BILLING_ENCRYPTION_KEY', 'PROVIDER_KEYS_ENCRYPTION_KEY'] as const;
/** Switches that keep mail, push messages and jobs in memory, for tests. */
const TEST_SWITCHES = ['MAIL_CAPTURE', 'PUSH_CAPTURE', 'JOBS_CAPTURE'] as const;

const parse = (value: string | undefined): URL | null => {
  try {
    return value ? new URL(value) : null;
  } catch {
    return null;
  }
};

/** What is wrong, one line per variable, never with a value in it: the lines go to the log. */
export function startProblems(env: Env): string[] {
  const name = env.APP_ENVIRONMENT;
  if (env.NODE_ENV === 'production' && !ENVIRONMENTS.some((known) => known === name))
    return [
      'APP_ENVIRONMENT must say staging or production (or local, for a build tried out on a PC).',
    ];
  if (name !== 'staging' && name !== 'production') return [];

  const problems: string[] = [];
  const secret = (variable: string, value: string | undefined, least = MIN_PASSWORD) => {
    if (!value) problems.push(`${variable} is not set.`);
    else if (PUBLIC_VALUE.test(value))
      problems.push(`${variable} is the public value of a template. Make a new one.`);
    else if (value.length < least)
      problems.push(`${variable} is too short: at least ${least} characters.`);
  };

  for (const [variable, role] of Object.entries(DATABASES)) {
    const url = parse(env[variable]);
    if (!url) problems.push(`${variable} is not set or is not a database address.`);
    else if (url.username !== role) problems.push(`${variable} must connect as ${role}.`);
    else secret(`The password in ${variable}`, decodeURIComponent(url.password));
  }

  secret('BETTER_AUTH_SECRET', env.BETTER_AUTH_SECRET, 32);
  secret('S3_ACCESS_KEY_ID', env.S3_ACCESS_KEY_ID, 3);
  secret('S3_SECRET_ACCESS_KEY', env.S3_SECRET_ACCESS_KEY);
  secret('SYNC_JWT_PRIVATE_KEY', env.SYNC_JWT_PRIVATE_KEY);
  // Without one the back office offers no push; with one it is our own.
  if (env.VAPID_PRIVATE_KEY) secret('VAPID_PRIVATE_KEY', env.VAPID_PRIVATE_KEY);

  const keys = new Set<string>();
  for (const variable of ENCRYPTION_KEYS) {
    // The second key may stand with the former one after a space, while it is being changed (ADR 0032).
    for (const value of (env[variable] ?? '').split(/\s+/)) {
      const key = Buffer.from(value, 'base64');
      if (key.length !== 32) problems.push(`${variable} must be 32 random bytes in base64.`);
      else if (key.toString('latin1').startsWith('local-only'))
        problems.push(`${variable} is the public value of .env.example. Make a new one.`);
      else if (keys.has(key.toString('hex')))
        problems.push(`${variable} is used twice. Every encryption key has to be another one.`);
      keys.add(key.toString('hex'));
    }
  }

  const hosts: Partial<Record<string, string>> = {};
  for (const variable of PUBLIC_ADDRESSES) {
    const url = parse(env[variable]);
    if (url?.protocol !== 'https:')
      problems.push(`${variable} must be the public address, starting with https://.`);
    else hosts[variable] = url.hostname;
  }
  const shared = env.AUTH_COOKIE_DOMAIN?.replace(/^\./, '');
  for (const variable of ['API_URL', 'APP_URL'])
    if (hosts[variable] && !(shared && hosts[variable].endsWith(`.${shared}`)))
      problems.push(`AUTH_COOKIE_DOMAIN must be the domain that ${variable} is on.`);

  // ONB-01: without it every caller seems to come from the proxy, and the limits per address count them as one.
  if (!env.TRUSTED_PROXIES?.trim())
    problems.push(
      "TRUSTED_PROXIES must say where our proxy calls from (docs/STAGING.md, step 'Proxy').",
    );

  for (const variable of TEST_SWITCHES)
    if (env[variable] === 'true') problems.push(`${variable} is for tests only.`);
  if (env.S3_AUTO_CREATE_BUCKET === 'true')
    problems.push('S3_AUTO_CREATE_BUCKET is for local use only.');
  if (name === 'production')
    for (const variable of ['PAYSTACK_URL', 'ZEPTOMAIL_URL'])
      if (env[variable])
        problems.push(`${variable} points at a stand-in. Leave it empty in production.`);
  return problems;
}

/** Stops the process before anything listens or takes a job. */
export function assertReadyToStart(env: Env = process.env): void {
  const problems = startProblems(env);
  if (problems.length > 0)
    throw new Error(
      `Not starting, ${problems.length} setting(s) to put right:\n${problems.map((line) => `- ${line}`).join('\n')}`,
    );
}
