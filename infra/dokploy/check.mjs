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
