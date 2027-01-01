// Creates one migrated database for this test run and drops it afterwards.
// Locally that is on the compose Postgres (pnpm infra:up); in CI on the Postgres service.
import { createTestDatabase } from '@dip-ledger/db/testing';
import type { TestProject } from 'vitest/node';

export default async function setup(project: TestProject) {
  const database = await createTestDatabase();
  project.provide('testDatabase', {
    adminUrl: database.adminUrl,
    ownerUrl: database.ownerUrl,
    appUrl: database.appUrl,
    consoleUrl: database.consoleUrl,
    keysUrl: database.keysUrl,
    eraserUrl: database.eraserUrl,
  });
  return () => database.drop();
}
