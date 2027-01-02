import type { Event } from '@sentry/core';
import { describe, expect, it } from 'vitest';
import { cleanEvent, cleanTags, cleanText, notTooOften } from './clean.js';

/** What must never leave, in messages such as the ones a library or our own code could make. */
const SECRETS: [what: string, message: string, mustGo: string[]][] = [
  ['a password', 'Sign-in failed with password: hunter two', ['hunter', 'two']],
  ['a quoted password', 'Cannot use password "Ade-Secret-9"', ['Ade', 'Secret']],
  ['a PIN', 'PIN 482913 does not match', ['482913']],
  ['an emailed code', 'code is 771204 for ade@example.com', ['771204', 'ade', 'example.com']],
  [
    'a bearer token',
    'Request with Authorization: Bearer abcdefghij.klmnop failed',
    ['abcdefghij', 'klmnop'],
  ],
  [
    'one after the other',
    'Refused password: hunter, secret: bola pin: two Bearer abc.def',
    ['hunter', 'bola', 'two', 'abc', 'def'],
  ],
  ['a Paystack key', 'Paystack refused sk_live_9f8a7b6c5d', ['sk_live', '9f8a']],
  ['a long token', 'No row for abcdefghijklmnopqrstuvwxyzabcdefgh', ['abcdefghij']],
  ['a card', 'Charge failed for 4084 0840 8408 4081 408', ['4084', '0840', '408']],
  ['a name', 'No account for Bisi Adeyemi', ['Bisi', 'Adeyemi']],
  ['a name with marks', 'Ọlá Ṣọlá-Ògún was not found', ['Ọlá', 'Ògún', 'lá']],
  ['a name in capitals', 'Cannot pay ADE PETROLEUM LTD', ['ADE', 'PETROLEUM', 'LTD']],
  ['a name in small letters', 'name: bisi adeyemi is taken', ['bisi', 'adeyemi']],
  ['a phone number', 'Cannot send to +234 803 123 4567', ['234', '803', '4567']],
  ['a phone number in one', 'phone=08031234567', ['0803']],
  ['an amount', 'Short by ₦12,500.50 in the till', ['12', '500', '₦']],
  ['an amount in kobo', 'Expected 1250050 but got 99n', ['1250050', '99']],
  [
    'an address with a code in it',
    'Cannot load https://app.dipledger.com/invitations/tok?email=a',
    ['tok', 'invitations', 'email=a'],
  ],
  [
    'the value of a key in Postgres',
    'duplicate key value violates unique constraint "users_email_key" Key (email)=(ade@example.com)',
    ['ade', 'example.com'],
  ],
  [
    'the values of a query',
    'Failed query: insert into "users" ("name") values ($1)\nparams: Bisi Ade,08031234567',
    ['Bisi', '0803', 'params'],
  ],
  [
    'a piece of JSON',
    `Unexpected token 'A', "{"name":"Ade"... is not valid JSON`,
    ['name":', 'Ade'],
  ],
  ['a name as a key', "Cannot read properties of undefined (reading 'Ade')", ['Ade']],
  ['an object', 'Refused { payee: bola, total: nine } today', ['bola', 'nine']],
  ['an address on the network', 'connect ECONNREFUSED 10.0.1.7:5432', ['10.0', '5432']],
];

describe('NFR-13 what an error may say', () => {
  it.each(SECRETS)('NFR-13 NFR-08 takes out %s', (_, message, mustGo) => {
    const clean = cleanText(message);
    for (const secret of mustGo) expect(clean).not.toContain(secret);
  });

  it('NFR-13 keeps what helps to find the fault', () => {
    expect(cleanText("Cannot read properties of undefined (reading 'shiftId')")).toBe(
      'Cannot read properties of undefined (reading "shiftId")',
    );
    expect(cleanText('relation "shift_closings" does not exist')).toBe(
      'relation "shift_closings" does not exist',
    );
    expect(cleanText('connect ECONNREFUSED 127.0.0.1:6379')).toBe('connect ECONNREFUSED […]');
    expect(cleanText('The active tenant is not visible')).toBe('The active tenant is not visible');
    expect(cleanText('Failed query: select 1')).toBe('Failed query');
  });

  it('NFR-13 is quick and short, whatever it is given', () => {
    const start = performance.now();
    for (const piece of ['(', '"', "'", '[', 'a', '1', 'A', '{', 'password ', '://'])
      expect(cleanText(piece.repeat(200_000)).length).toBeLessThanOrEqual(300);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe('NFR-13 what an event may carry', () => {
  const event = {
    event_id: 'abc',
    platform: 'node',
    level: 'error',
    release: 'r1',
    environment: 'staging',
    server_name: 'vps-ade',
    user: { id: 'u-secret', email: 'ade@example.com', ip_address: '105.112.0.1' },
    request: { url: 'https://x/secret', data: { pin: '482913' }, headers: { cookie: 'secret' } },
    breadcrumbs: [{ message: 'secret' }],
    extra: { body: 'secret' },
    contexts: { device: { name: 'secret' } },
    tags: {
      app: 'api',
      tenant_id: '0193f5d2-0000-4000-8000-000000000001',
      route: '/shifts/:id',
      phone: 'secret',
      logger: 'Ade Petroleum secret',
    },
    exception: {
      values: [
        {
          type: 'TypeError',
          value: 'x is not a function',
          mechanism: { type: 'generic', data: { body: 'secret' } },
          stacktrace: {
            frames: [
              {
                filename: '/app/apps/api/dist/shifts.js',
                function: 'ShiftsService.close',
                lineno: 4,
                colno: 2,
                vars: { pin: 'secret' },
                context_line: 'secret',
              },
              {
                filename: 'https://app.dipledger.com/invitations/secret?x=1',
                function: 'secret()',
              },
              { filename: 'https://app.dipledger.com/_next/static/chunks/a.js?secret', lineno: 1 },
            ],
          },
        },
        { type: 'secret and more', value: '' },
      ],
    },
  } as unknown as Event;

  it('NFR-13 NFR-08 only what is named leaves: no person, request, address, variable or machine', () => {
    const text = JSON.stringify(cleanEvent(event));
    expect(text).not.toMatch(/secret|482913|ade@|105\.112|vps-ade/);
  });

  it('NFR-13 keeps the release, the business and where it happened', () => {
    const clean = cleanEvent(event);
    expect(clean).toMatchObject({
      release: 'r1',
      environment: 'staging',
      tags: {
        app: 'api',
        tenant_id: '0193f5d2-0000-4000-8000-000000000001',
        route: '/shifts/:id',
      },
    });
    const [first] = clean.exception!.values!;
    expect(first!.stacktrace!.frames!.map(({ filename }) => filename)).toEqual([
      'apps/api/dist/shifts.js',
      '[page]',
      '_next/static/chunks/a.js',
    ]);
    expect(first!.stacktrace!.frames![0]).toMatchObject({
      function: 'ShiftsService.close',
      lineno: 4,
    });
  });

  it('NFR-13 a tag holds an id or a code name, never words', () => {
    expect(cleanTags({ app: 'api', route: 'Bisi Ade', db_table: 'shifts', status: 500 })).toEqual({
      app: 'api',
      db_table: 'shifts',
      status: '500',
    });
  });

  it('NFR-13 the same error goes once a minute, and never more than 30 in one', () => {
    let at = 0;
    const mayGo = notTooOften(() => at);
    const one = (message: string) => mayGo(cleanEvent({ message }));
    expect(one('first')).toBe(true);
    expect(one('first')).toBe(false);
    const letters = [...'abcdefghijklmnopqrstuvwxyzabcdefghijklmn'];
    expect(letters.filter((letter, index) => one(letter.repeat(index + 1))).length).toBe(29);
    at = 60_000;
    expect(one('first')).toBe(true);
  });
});
