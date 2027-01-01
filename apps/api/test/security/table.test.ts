// NFR-06: the table in docs/SECURITY-REVIEW.md says what the code says. `pnpm --filter api security:table` makes it again.
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { effectiveGrant, ROLE_KEYS, ROLE_NAMES, type Permission } from '@dip-ledger/domain';
import { SyncHandlerRegistry } from '../../src/sync/sync-handlers.js';
import { JobsModule } from '../../src/worker.module.js';
import { NO_PERMISSION } from '../tenancy/no-permission.js';
import { ROUTES } from '../tenancy/routes.js';
import { JOBS, MESSAGES } from './background.js';
import { bootDiscovered, servedRoutes, type ServedRoute } from './served.js';

const DOCUMENT = resolve(import.meta.dirname, '../../../../docs/SECURITY-REVIEW.md');
const START = '<!-- table:start -->';
const END = '<!-- table:end -->';

let app: INestApplication;
beforeAll(async () => {
  ({ app } = await bootDiscovered());
});
afterAll(() => app?.close());

const code = (text: string) => `\`${text}\``;
const row = (...cells: string[]) => `| ${cells.join(' | ')} |`;
const head = (...cells: string[]) => [row(...cells), row(...cells.map(() => '---'))];

/** The roles that hold a permission, as the PRD's matrix has them. */
function rolesWith(permission: Permission, companyWide: boolean): string {
  const station = companyWide ? null : 'here';
  const holders = ROLE_KEYS.filter((role) =>
    effectiveGrant([{ role, stationId: role === 'owner' ? null : 'here' }], permission, station),
  );
  const everywhere = ROLE_KEYS.filter(
    (role) =>
      !holders.includes(role) && effectiveGrant([{ role, stationId: null }], permission, null),
  );
  return [
    ...holders.map((role) => ROLE_NAMES[role]),
    ...everywhere.map((role) => `${ROLE_NAMES[role]} of the whole business`),
  ].join(', ');
}

/** Who may call it, and the tests that prove who may not. */
function who(route: ServedRoute): { caller: string; proof: string } {
  const entry = ROUTES[route.route]!;
  if (entry.access === 'admin')
    return { caller: 'A platform admin with a second factor', proof: 'C, N' };
  if (route.access === 'public') {
    const why = entry.access === 'public' ? entry.reason : NO_PERMISSION[route.route];
    return { caller: `Anybody: ${why}`, proof: entry.access === 'tenant' ? 'B' : 'P' };
  }
  if (route.permission)
    return {
      caller: rolesWith(route.permission, route.companyWide),
      proof: route.permission === 'expense.request' ? 'B, N, I' : 'B, N, R, I',
    };
  const why = NO_PERMISSION[route.route]!.replace(/^every member: /, '');
  return { caller: `Every member: ${why}`, proof: 'B, N, I' };
}

function table(): string {
  const routes = servedRoutes(app);
  const registry = app.get(SyncHandlerRegistry);
  const lines = [
    '<!-- prettier-ignore-start -->',
    '',
    `### Endpoints (${routes.length})`,
    '',
    ...head('Endpoint', 'Who may call it', 'Permission', 'Plan feature', 'Proof'),
    ...routes.map((route) => {
      const { caller, proof } = who(route);
      const permission = route.permission ? code(route.permission) : '–';
      return row(
        code(route.route),
        caller,
        route.companyWide ? `${permission}, whole business` : permission,
        route.features.map(code).join(' or ') || '–',
        route.features.length > 0 ? `${proof}, F` : proof,
      );
    }),
    '',
    `### Tables a device uploads to (${registry.tables().length})`,
    '',
    'Through `POST /sync/upload`. The permission is checked for the person who made the record, as they were then.',
    '',
    ...head('Table', 'Whose records', 'Permission', 'Plan feature', 'Proof'),
    ...registry
      .tables()
      .sort()
      .map((name) => {
        const { permission, permissionOf, entitlement } = registry.get(name)!;
        const features =
          entitlement === undefined
            ? []
            : typeof entitlement === 'string'
              ? [entitlement]
              : entitlement;
        return row(
          code(name),
          permission ? rolesWith(permission, false) : 'Any role at the station, about themself',
          (permission ? code(permission) : '–') + (permissionOf ? ', or the one of its till' : ''),
          features.map(code).join(' or ') || '–',
          [
            permission && permission !== 'expense.request' ? 'I, R' : 'I',
            ...(features.length ? ['F'] : []),
          ].join(', '),
        );
      }),
    '',
    `### Jobs (${Object.keys(JOBS).length})`,
    '',
    ...head('Job', 'What it does', 'Who starts it, and what it sees', 'Proof'),
    ...Object.entries(JOBS).map(([name, { does, by, proof }]) =>
      row(code(name), does, by, code(proof)),
    ),
    '',
    `### Messages over the WebSocket (${Object.keys(MESSAGES).length})`,
    '',
    ...head('Message', 'What it says', 'Who hears it', 'Proof'),
    ...Object.entries(MESSAGES).map(([name, { does, by, proof }]) =>
      row(code(name), does, by, code(proof)),
    ),
    '',
    '<!-- prettier-ignore-end -->',
  ];
  return lines.join('\n');
}

it('NFR-06 every endpoint, upload table, job and message of the code is in docs/SECURITY-REVIEW.md as it is', () => {
  const document = readFileSync(DOCUMENT, 'utf8');
  const [before, rest] = document.split(START) as [string, string];
  const made = `${before}${START}\n\n${table()}\n\n${END}${rest.split(END)[1]}`;
  if (process.env.SECURITY_TABLE === 'write') writeFileSync(DOCUMENT, made);
  else expect(made, 'Run `pnpm --filter api security:table` and commit the table.').toBe(document);
});

it('NFR-06 no work in the background and no message is missing in the table', () => {
  const providers = Reflect.getMetadata('providers', JobsModule) as unknown[];
  const starts = providers.flatMap((each) =>
    typeof each === 'function' && 'onApplicationBootstrap' in (each.prototype as object)
      ? [each.name]
      : [],
  );
  const queue = readFileSync(
    resolve(import.meta.dirname, '../../src/notifications/job-queue.ts'),
    'utf8',
  );
  const names = [.../name: ((?:'\w+'(?: \| )?)+);/.exec(queue)![1]!.matchAll(/'(\w+)'/g)];
  expect(Object.keys(JOBS).sort()).toEqual(
    starts
      .flatMap((name) =>
        name === 'JobRunner' ? names.map(([, job]) => `JobRunner ${job}`) : [name],
      )
      .sort(),
  );
  const source = resolve(import.meta.dirname, '../../src');
  const said = globSync('**/*.ts', { cwd: source }).flatMap((file) => {
    const text = readFileSync(resolve(source, file), 'utf8');
    if (!text.includes("from 'ws'")) return [];
    // Nothing is read from a page.
    expect(text).not.toMatch(/\.on\('message'/);
    return [...text.matchAll(/\.send\((.*?)\)/g)].map(([, message]) => message);
  });
  expect(new Set(said)).toEqual(new Set(Object.keys(MESSAGES).map((name) => `'${name}'`)));
  for (const { proof } of [...Object.values(JOBS), ...Object.values(MESSAGES)])
    expect([proof, existsSync(resolve(import.meta.dirname, '..', proof))]).toEqual([proof, true]);
});
