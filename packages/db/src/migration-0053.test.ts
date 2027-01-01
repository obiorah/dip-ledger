import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readPhone } from '@dip-ledger/domain';
import { createTestDatabase, withClient, type TestDatabase } from './testing/index.js';

// ONB-01: 0053 brings the numbers already stored to the form the app reads, by the rule of readPhone.
const migration = readFileSync(
  new URL('../migrations/0053_contact_numbers.sql', import.meta.url),
  'utf8',
);
const conversion = migration.slice(migration.indexOf('CREATE FUNCTION pg_temp.read_phone'));
let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

it('ONB-01 numbers already stored come to one form, and one that cannot be read stays as typed', async () => {
  const typed = [
    '08031234567',
    '0803 123 4567',
    '+234 (0) 803-123-4567',
    '00234 803 123 4567',
    '234 803 123 4567',
    '01 234 5678',
    '+44 7911 123456',
    '+0044 7911 123456',
    '+1 (415) 555-0100',
    '803 123 4567',
    '0803 123 456',
    '+234 803 123 456',
    '0803 123 4567 or 0805 123 4567',
    'call me',
  ];
  const stored = await withClient(database.ownerUrl, async (c) => {
    await c.query(
      `INSERT INTO users (name, email, phone)
       SELECT 'A', 'p' || n || '@example.com', phone FROM unnest($1::text[]) WITH ORDINALITY t(phone, n)`,
      [typed],
    );
    await c.query(conversion);
    const { rows } = await c.query<{ phone: string }>(
      `SELECT phone FROM users WHERE email LIKE 'p%@example.com' ORDER BY substring(email, '\\d+')::int`,
    );
    return rows.map((row) => row.phone);
  });
  expect(stored).toEqual(typed.map((each) => readPhone(each) ?? each));
});
