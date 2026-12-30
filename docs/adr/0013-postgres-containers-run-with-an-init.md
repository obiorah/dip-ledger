# 0013: Every Postgres container runs with an init

- Status: accepted by the CTO
- Date: 29 December 2026

## Context

From 18 to 29 December the local Postgres crashed 13 times. Each crash logged
`server process (PID N) was terminated by signal 13: Broken pipe`, ended every connection, and left the
database in crash recovery for 5 to 20 minutes while it fsynced each file of the data directory. Tests,
PowerSync and both sessions failed with "the database system is in recovery mode".

The container ran Postgres as PID 1, with a `pg_isready` healthcheck run inside it every 5 seconds. On a
loaded machine a healthcheck can hang past its timeout. Its process is then left without a parent inside
the container, so PID 1 (Postgres) becomes its parent. When it dies of a broken pipe, Postgres reaps it,
does not know it, and treats it as a crashed backend: it restarts every backend and runs crash recovery.
A real backend cannot die of a broken pipe, because Postgres ignores that signal. Podman events showed a
healthcheck that hung from 21:55:05 to 21:55:48 UTC, the second of the fourth crash on 29 December.

## Decision

- Every Postgres container runs with an init as PID 1: `init: true` in Compose files (local, and the
  Dokploy files for staging and production when they are written), `--init` for the CI service container.
  The init reaps orphans, so Postgres never sees them.
- The main local Postgres sets `recovery_init_sync_method=syncfs`, so a crash recovery syncs the disk once
  instead of fsyncing every file.
- The test suites use their own local server, `postgres-test`, with durability off (`fsync`,
  `synchronous_commit` and `full_page_writes` off). Those settings are for that server only, never for a
  server that holds data anyone keeps.

## Consequences

- Staging and production have healthchecks too; without the init, this fault would stop real stations.
  Removing `init: true` from a Postgres service is a change to this decision and needs a new ADR.
- A test run that is stopped part-way leaves `dl_test_` databases behind; `createTestDatabase` drops those
  older than a day on its server at the start of a run.
- Each developer adds the `TEST_DATABASE_*` keys from `.env.example` to `.env`. Without them the tests use
  the main server, as CI does.
