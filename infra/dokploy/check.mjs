// CI: reads the Compose file as Docker does, with each template, and checks what must never change by accident.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const here = import.meta.dirname;
const read = (...path) => readFileSync(join(here, ...path), 'utf8');
const problems = [];
const expect = (right, problem) => right || problems.push(problem);

const compose = (file, template) =>
  JSON.parse(
    // Docker itself refuses a variable that the file needs and the template lacks.
    execFileSync(
      'docker',
      [
        'compose',
        '--env-file',
        join(here, template),
        '--file',
        join(here, file),
        '--profile',
        '*',
        'config',
        '--format',
        'json',
      ],
      { encoding: 'utf8' },
    ),
  );

/**
 * NFR-05: what Traefik serves of a service is served over HTTPS only. Plain HTTP goes on to HTTPS, and our own
 * hosts tell the browser to stay there for a year (HSTS). GlitchTip has no plain HTTP router at all.
 */
function checkHttps(where, labels, ours) {
  const routers = [
    ...new Set(
      Object.keys(labels).flatMap(
        (key) => /^traefik\.http\.routers\.([^.]+)\./.exec(key)?.[1] ?? [],
      ),
    ),
  ].map((name) => {
    const label = (key) => labels[`traefik.http.routers.${name}.${key}`];
    const middleware = (key) =>
      (label('middlewares') ?? '')
        .split(',')
        .map((each) => labels[`traefik.http.middlewares.${each}.${key}`])
        .find(Boolean);
    return { name, label, middleware, host: /Host\(`([^`]+)`\)/.exec(label('rule') ?? '')?.[1] };
  });
  expect(routers.length > 0, `${where} is public and has no router`);
  const secure = routers.filter(({ label }) => label('entrypoints') === 'websecure');
  const plain = routers.filter((router) => !secure.includes(router));
  for (const { name, label, middleware, host } of secure) {
    expect(label('tls.certresolver'), `${where}: router ${name} has no certificate (NFR-05)`);
    if (!ours) continue;
    expect(
      Number(middleware('headers.stsSeconds')) >= 31_536_000,
      `${where}: router ${name} sends no HSTS of a year (NFR-05)`,
    );
    expect(
      plain.some((router) => router.host === host),
      `${where}: http://${host} does not go on to HTTPS (NFR-05)`,
    );
  }
  for (const { name, middleware } of plain)
    expect(
      middleware('redirectscheme.scheme') === 'https',
      `${where}: router ${name} serves plain HTTP (NFR-05)`,
    );
}

const stacks = [
  ['docker-compose.yml', 'staging.env.example'],
  ['docker-compose.yml', 'production.env.example'],
  ['glitchtip.yml', 'glitchtip.env.example'],
];
for (const [file, template] of stacks)
  for (const [name, service] of Object.entries(compose(file, template).services)) {
    const where = `${file} with ${template}: ${name}`;
    // ADR 0013: a Postgres that is PID 1 takes an orphan for a crashed backend and restarts.
    expect(service.init === true, `${where} has no \`init: true\` (ADR 0013)`);
    for (const port of service.ports ?? [])
      expect(port.host_ip === '127.0.0.1', `${where} opens port ${port.published} to the internet`);
    if (service.labels?.['traefik.enable'] === 'true')
      checkHttps(where, service.labels, file === 'docker-compose.yml');
    expect(
      file !== 'docker-compose.yml' ||
        service.mem_limit ||
        service.restart === 'no' ||
        name === 'postgres',
      `${where} has no memory limit`,
    );
    expect(!service.privileged, `${where} is privileged`);
    const inside = [
      'postgres',
      'redis',
      'worker',
      'migrate',
      'backup',
      'backup-files',
      'disk',
    ].includes(name);
    expect(
      !inside || !('dokploy-network' in (service.networks ?? {})),
      `${where} is on Traefik's network`,
    );
  }

// ADR 0035: the internet reaches the S3 port of the file store, and there our bucket only.
for (const template of ['staging.env.example', 'production.env.example']) {
  const { labels, environment } = compose('docker-compose.yml', template).services.files;
  const ports = Object.keys(labels).filter((key) => key.endsWith('.loadbalancer.server.port'));
  expect(
    ports.length === 1 && labels[ports[0]] === '9000',
    `files with ${template}: Traefik reaches another port than 9000`,
  );
  for (const [key, rule] of Object.entries(labels))
    if (/routers\.[^.]+-files\.rule$/.test(key))
      expect(
        rule.endsWith(`) && PathPrefix(\`/${environment.S3_BUCKET}\`)`),
        `files with ${template}: more than our bucket is open`,
      );
}
const [, major, minor] =
  /seaweedfs:(\d+)\.(\d+)@/.exec(read('..', 'file-store', 'Dockerfile')) ?? [];
expect(
  Number(major) > 4 || (Number(major) === 4 && Number(minor) >= 42),
  'SeaweedFS may not be below 4.42 (ADR 0035)',
);

const keys = (text) => [...text.matchAll(/^([A-Z0-9_]+)=/gm)].map((found) => found[1]);
const staging = read('staging.env.example');
const production = read('production.env.example');
expect(
  keys(staging).join() === keys(production).join(),
  'The two templates do not have the same variables',
);
const used = new Set(
  [...read('docker-compose.yml').matchAll(/\$\{([A-Z0-9_]+)/g)].map((found) => found[1]),
);
for (const key of keys(staging))
  expect(used.has(key), `${key} is in the templates and used nowhere`);
for (const key of used) expect(keys(staging).includes(key), `${key} is not in the templates`);

const version = (text) => /powersync-service:([\d.]+)/.exec(text)?.[1];
expect(
  version(read('docker-compose.yml')) === version(read('..', 'docker-compose.yml')),
  'PowerSync has another version here than in infra/docker-compose.yml',
);

if (problems.length > 0) {
  console.error(problems.map((line) => `- ${line}`).join('\n'));
  process.exit(1);
}
console.log('The Compose files for staging and production are in order.');
