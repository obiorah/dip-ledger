// NFR-06: a row of one business can never point at a row of another, whatever a service forgets to check.
import { expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';

it('NFR-06 PLT-01 every reference between tables of a business is by its tenant_id too', async () => {
  const { rows } = await withClient(inject('testDatabase').adminUrl, (admin) =>
    admin.query<{ key: string; bare: boolean }>(
      `SELECT c.conrelid::regclass || '.' || c.conname AS key,
              NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'tenant_id'
                             AND a.attnum = ANY (c.conkey)) AS bare
         FROM pg_constraint c
        WHERE c.contype = 'f' AND c.conparentid = 0
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'tenant_id')
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.confrelid AND a.attname = 'tenant_id')`,
    ),
  );
  expect(rows.length).toBeGreaterThan(150);
  expect(rows.filter(({ bare }) => bare).map(({ key }) => key)).toEqual([]);
});
