# 0003: How PowerSync reads tenant data, and how a device proves which tenant it is

- Status: proposed (P1.2, DEV-02), for the CTO's review
- Date: 18 December 2026

## Context

PowerSync Open Edition (a locked decision) replicates from Postgres by logical replication. Its replication
role must read every tenant's rows for the initial copy, and every tenant table has `FORCE ROW LEVEL SECURITY`.
A role that RLS applies to would see no rows. Hard rule 2 says the API never bypasses RLS. That rule is about
the API and the worker, but this role is a second way into tenant data, so the exception is written down here.

PowerSync also has to know which tenant and station a device belongs to. It learns this from a JWT, which the
API signs. PowerSync's docs say HS256 shared secrets are "not recommended for production" and recommend
asymmetric keys.

## Decision

1. **A dedicated replication role.** `pnpm db:migrate` creates `powersync_replicator` with `REPLICATION` and
   `BYPASSRLS`. It is not a superuser, has no `CREATEROLE` or `CREATEDB`, and has `SELECT` only on the tables
   in the `powersync` publication. Migrations add synced tables to the publication, and the grant follows.
   The API and the worker never use this role.
2. **Isolation is in the sync config.** Every stream in `infra/powersync/sync-config.yaml` filters on
   `auth.parameter('tenant_id')`. Station data also filters on `auth.parameter('station_ids')`. Columns are
   listed by name, so a new column reaches devices only when someone lists it.
3. **The API signs the token with Ed25519.** `POST /sync/token` is for device sessions only. It returns a
   10-minute JWT with the claims `sub`, `tenant_id`, `station_ids` (the device's station), `user_id` and
   `device_id`, and `aud` set to `dip-ledger-sync`. PowerSync checks the token against the public key at
   `GET /sync/jwks`. It holds no secret and cannot mint tokens itself. The key id comes from the public key,
   so changing `SYNC_JWT_PRIVATE_KEY` rotates it.
4. **PowerSync's storage is a separate database** (`powersync_storage`), owned by its own role, on the same
   Postgres server.
5. **Uploads never write tables directly** (offline rule 3). `POST /sync/upload` journals every change in
   `sync_uploads`, which is tenant-scoped with RLS, and applies it through a registered domain handler as the
   signed-in staff member.

## How it is checked

- `pnpm db:check-rls` fails in these cases:
  - the replication role is a superuser;
  - it holds any privilege other than `SELECT`;
  - it can read a table that is not published.
- An API test fails if any sync stream query does not filter on the token's tenant.
- The cross-tenant suite covers `POST /sync/token` (the claims name only the caller's tenant and station) and
  `POST /sync/upload`.

## Consequences

- Reviewers must check every change to `sync-config.yaml` as if it were an RLS policy.
- Staging and production each need their own `SYNC_JWT_PRIVATE_KEY`, made with `pnpm --filter api sync:keygen`.
  They also need `PS_BLOCK_LOCAL_JWKS=true` unless PowerSync reaches the API over a private network.
- Postgres runs with `wal_level=logical`.
