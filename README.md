# Dip Ledger

Multi-tenant SaaS for Nigerian petrol station businesses. Requirements are in [docs/PRD.md](docs/PRD.md), working
rules in [CLAUDE.md](CLAUDE.md) and conventions in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run it locally

You need Git, Node 24 (see `.nvmrc`), pnpm 10 and Podman with a Compose provider (Podman Desktop can install one).
On Windows and macOS, start the Podman VM first, and again after each reboot:

```sh
podman machine start
```

Then, from a fresh clone:

```sh
pnpm install && pnpm infra:up && pnpm db:migrate && pnpm db:seed && pnpm dev
```

`pnpm infra:up` creates `.env` from `.env.example` the first time. Its first run also downloads the images, so it
takes a few minutes. To use Docker instead of Podman, set `CONTAINER_ENGINE=docker`.

| What            | Where (default ports, all set in `.env`)             |
| --------------- | ---------------------------------------------------- |
| `apps/web`      | http://localhost:3000 (`WEB_PORT`)                   |
| `apps/admin`    | http://localhost:3001 (`ADMIN_PORT`)                 |
| `apps/api`      | http://localhost:4000 (`API_PORT`)                   |
| `apps/worker`   | Runs background jobs from Redis (notifications)      |
| `apps/station`  | Metro on port 8081 (`METRO_PORT`)                    |
| Postgres        | 127.0.0.1:5433 (`POSTGRES_PORT`)                     |
| Redis           | 127.0.0.1:6380 (`REDIS_PORT`)                        |
| File store (S3) | http://localhost:9010 (`FILE_STORE_PORT`)            |
| Mailpit (inbox) | http://localhost:8026 (`MAILPIT_WEB_PORT`)           |
| Mailpit SMTP    | 127.0.0.1:1026 (`MAILPIT_SMTP_PORT`, `SMTP_URL`)     |
| PowerSync       | http://localhost:8080 (`POWERSYNC_PORT`, `SYNC_URL`) |

Offline sync (PowerSync, DEV-02) runs on its own, after `pnpm db:migrate` has created its roles and database:
`pnpm sync:up`. It listens on http://localhost:8080 (`POWERSYNC_PORT`, `SYNC_URL`) and checks device tokens
against the API's `GET /sync/jwks`, so start the API too. The container reaches the API as `api-host`; on
Podman for Windows `pnpm sync:up` looks up the Windows address each time, so rerun it after WSL restarts. See [ADR 0003](docs/adr/0003-powersync-replication-and-sync-tokens.md).

To run the station app on its own, with Expo's keyboard shortcuts: `pnpm --filter station dev`.
To run it on an Android phone over USB (adb reverse, the EAS development build, screenshots), see
[docs/station-device.md](docs/station-device.md).

`pnpm db:seed` creates two demo businesses, Sunrise Fuels and Harbour Petroleum, with stations, tanks, pumps,
fuel prices and (Sunrise) 3,000 mart items, and prints their logins. The
password for every demo login is `dipledger-demo`. It also prints the device header and the staff PINs for trying
PIN sign-in. Sign in through the API:

```sh
curl -c jar -H 'content-type: application/json' -H 'origin: http://localhost:3000' -d '{"email":"owner.sunrise@example.com","password":"dipledger-demo"}' \
  http://localhost:4000/auth/sign-in/email
curl -b jar http://localhost:4000/me
```

If a port is taken, change it in `.env`, and change the same port in the URLs that use it (`DATABASE_*_URL`,
`REDIS_URL`, `S3_ENDPOINT`, `SMTP_URL`). `pnpm infra:up` warns when they disagree, or when `.env` is missing a key
that `.env.example` has.

### Measure it on a year of data

`pnpm db:seed-year` makes a second database, `dip_ledger_year`, on your own machine: a business of 20 stations with a
year of work and 199 small ones (about 5 minutes and 6 GB of disk; it replaces the one from before). It never touches the
demo data. Run the API with the `DATABASE_*` addresses pointed at that database, then
`node apps/api/test-speed/year/load.mjs people` (`open` adds 20 open dashboards, ADR 0015). The targets and the last results are in `docs/adr/0028`.

### Run it for a demo or rehearsal

`pnpm dev` watches files and restarts the API when it thinks one changed, which can fail a save mid-shift. For a
demo, run production builds instead: the API and worker from `dist` with no watching, the web app with `next start`,
and Metro for the station development build. Stop `pnpm dev` first (Ctrl+C), because it uses the same folders.

```sh
pnpm infra:up && pnpm sync:up   # the local stack and PowerSync, as for pnpm dev
pnpm demo:build                 # builds the API, worker and web app (a few minutes)
pnpm demo:start                 # starts them in the background and waits until each answers
pnpm demo:check                 # shows up or DOWN for the API, worker, web app, Metro and PowerSync
pnpm demo:stop                  # stops only what demo:start started
```

`demo:start` writes each app's log to `.demo/<name>.log`, and their process ids to `.demo/pids.json`. `demo:stop`
stops only those processes, so other projects on the machine keep running. Rebuild after pulling new code.
The admin console is not part of it: run `pnpm --filter admin dev` if you need it.

To give a rehearsal or a demo its own clean business, seed one under a new name:
`pnpm db:seed --demo "Rehearsal Fuels"`. It has an owner, a station manager and a pump attendant, and a
station with tanks, pumps, nozzles and prices, but no shifts and no device. It prints the logins. The emails follow
the name, for example `owner.rehearsal-fuels@example.com`. Other demo data is left as it is.

To give Home and Shifts a full day to show, run `pnpm db:seed --today` while the API is running (`pnpm dev` or
`pnpm demo:start`). On its own, never with the normal or `--demo` seed, it adds shifts to Sunrise Ikeja's current
trading day the way the phone does: each attendant signs in on the Ikeja tablet and their records go up through
`POST /sync/upload`. You get one shift closed with no difference, one short within the manager's limit that opened
12.5 L above the last closing meter, one short above it for the owner, two still open (one since the day before),
and a card terminal total ₦12,000 below the card sales. Every time has already passed. Running it again on the same
trading day adds nothing, and it changes nothing that is already there; when earlier shifts still hold the
nozzles, it adds a pump. It refuses a database or API that is not on this machine.

For a full walk of the station app, run `pnpm db:seed --walk` after `--today`, the same way. It adds Ngozi Eze (staff
number 0015, PIN 5555) with a closed shift on most trading days since 1 Dec, for reports a month back, and today a
shift over by ₦3,000 for the manager; Kemi Bello (0016, PIN 6666) open now with 600 sales; and the staff PIN 1010
for the owner, Adaeze Nwosu (0001), so the owner can sign in on the phone.

For the shop stock, run `pnpm db:seed --mart-stock` the same way, after the normal seed (`--walk` runs it too).
Through the API, signed in as the owner, the manager and the storekeeper (`store.sunrise@example.com`), it gives
Sunrise Ikeja:

- three suppliers;
- an order to Chivita received in two parts, with a juice batch near its expiry date;
- goods received without an order;
- a posted count, one biscuit short;
- a damaged write-off and a theft waiting for the manager;
- two transfers to Lekki, one on the way and one that arrived short;
- Chivita's first delivery invoiced and part paid.

Running it again adds nothing.

## Commands

| Command                                     | What it does                                                                                                                             |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint`, `typecheck`, `test`            | Checks every package (CI runs these on each PR)                                                                                          |
| `pnpm lint:criteria`                        | Checks that each criterion of Phase 1 has a test with its ID (part of `pnpm lint`)                                                       |
| `scripts/check-secrets.sh origin/main HEAD` | Looks for keys and passwords in your new commits (CI does it on each PR; Linux)                                                          |
| `pnpm format`                               | Formats the code; CI runs `pnpm format:check`                                                                                            |
| `pnpm build`                                | Builds every package except the Android app                                                                                              |
| `pnpm turbo test --filter api`              | Runs one task for one package                                                                                                            |
| `pnpm infra:down`                           | Stops the local stack and keeps its data                                                                                                 |
| `pnpm infra:ps`, `infra:logs`               | Shows the local stack's status or logs                                                                                                   |
| `pnpm db:generate`                          | Writes a SQL migration from the Drizzle schema                                                                                           |
| `pnpm db:migrate`                           | Creates the database roles, applies migrations                                                                                           |
| `pnpm db:check-rls`                         | Fails if a tenant table lacks forced RLS                                                                                                 |
| `pnpm db:min-app-version`                   | Sets the oldest station app version that may upload (DEV-12): `pnpm db:min-app-version 0.2.0 "reason"`, or `none` to end it              |
| `pnpm stock:rebuild`                        | Makes the running shop-stock positions again from the ledger (ADR 0023); `--check` only says how many figures differ. Needs `pnpm build` |

## The file store

SeaweedFS ([ADR 0035](docs/adr/0035-seaweedfs-for-files.md)), built from [infra/file-store](infra/file-store): the same image
here, in CI and on the servers. It has no console; its files are in the volume `files_data`.

**Once, on a PC that had MinIO before.** Its container still holds port 9010, so take it away, then start the stack. The
new volume is made by itself, and the bucket when the API starts. No line of `.env` has to change. Photos and exports of
before stay in the old volume and do not open any more; no real customer has any.

```sh
podman rm -f $(podman ps -aq --filter name=minio)
```

```sh
pnpm infra:up
```

## Tenant isolation (PLT-01, PLT-02)

- Six database logins, all in `.env`: `DATABASE_ADMIN_URL` (superuser, used only by `pnpm db:migrate` to create
  the roles), `DATABASE_OWNER_URL` (`app_owner`, owns the schema and runs migrations) and `DATABASE_URL`
  (`app_user`, what the API and worker use: no superuser, no `BYPASSRLS`, owns nothing). The API refuses to start
  if `DATABASE_URL` is any other kind of role. `DATABASE_CONSOLE_URL` (`app_console`) and `DATABASE_KEYS_URL`
  (`app_keys`) are for the platform console below. `DATABASE_ERASER_URL` (`app_sample_eraser`) removes sample data and sees
  no real business (ADR 0034).
- Query tenant data only inside `withTenant({ tenantId, userId }, tx => …)` from `@dip-ledger/db`. It sets
  `app.tenant_id` for that transaction; without it, every tenant table returns nothing.
- A new tenant table needs `tenant_id uuid not null`, `SELECT app_private.enable_tenant_rls('<table>');` in its
  migration, and an entry in [apps/api/test/tenancy/fixtures.ts](apps/api/test/tenancy/fixtures.ts). A new endpoint
  needs an entry in [apps/api/test/tenancy/routes.ts](apps/api/test/tenancy/routes.ts). CI fails without them.
- Tests create a throwaway database per run on the local stack (`pnpm infra:up` first), named `dl_test_…`, and drop
  it at the end.

## Platform console (ADM-01, ADR 0031)

`apps/admin` is for the people who run Dip Ledger, not for a business's people. To use it locally:

1. Add `DATABASE_CONSOLE_URL` to `.env`, as in `.env.example`, and run `pnpm db:migrate`, which makes its database role.
2. Run `pnpm build`, then `pnpm platform:admin add you@example.com "Your Name"`. It prints a password once.
3. Open http://localhost:3001, sign in, and set up a code app on your phone. The console asks for its code every time.

To set the Paystack and ZeptoMail settings in the console (ADR 0032), `.env` also needs `DATABASE_KEYS_URL` and
`PROVIDER_KEYS_ENCRYPTION_KEY` from `.env.example`, and `pnpm db:migrate` once more. Without them only the settings in `.env`
count. Trying it with real keys: [docs/PAYSTACK-TESTING.md](docs/PAYSTACK-TESTING.md) and
[docs/ZEPTOMAIL-TESTING.md](docs/ZEPTOMAIL-TESTING.md).

`pnpm platform:admin reset <email>` is for a lost phone; `remove <email>` ends somebody's access.

## Staging and production

[docs/STAGING.md](docs/STAGING.md) goes from an empty server to a working staging, step by step. The images are in
`infra/docker`, the Compose file and the templates of the settings in `infra/dokploy`, the backups in `infra/postgres`.
Nothing is deployed yet.

## Object storage

The API reaches object storage only through `StorageService` ([apps/api/src/storage](apps/api/src/storage)), over the
plain S3 API, configured by the `S3_*` settings. Locally that is SeaweedFS, and `S3_AUTO_CREATE_BUCKET=true` creates the
bucket on first start. The kit for staging uses it too, and makes the bucket itself; another provider is a settings change.
