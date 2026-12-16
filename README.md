# Dip Ledger

Multi-tenant SaaS for Nigerian petrol station businesses. Requirements are in [docs/PRD.md](docs/PRD.md), working
rules in [CLAUDE.md](CLAUDE.md) and conventions in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run it locally

You need Git, Node 22 (see `.nvmrc`), pnpm 10 and Podman with a Compose provider (Podman Desktop can install one).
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

| App            | Where                                               |
| -------------- | --------------------------------------------------- |
| `apps/web`     | http://localhost:3000                               |
| `apps/admin`   | http://localhost:3001                               |
| `apps/api`     | http://localhost:4000                               |
| `apps/worker`  | Prints its greeting in the terminal, then exits     |
| `apps/station` | Metro on port 8081; open it on an emulator or phone |
| MinIO console  | http://localhost:9001 (login in `.env`)             |

To run the station app on its own, with Expo's keyboard shortcuts: `pnpm --filter station dev`.

If a port is taken, change it in `.env`. For Postgres and Redis, change the port in `DATABASE_URL` or `REDIS_URL` too.

## Commands

| Command                          | What it does                                    |
| -------------------------------- | ----------------------------------------------- |
| `pnpm lint`, `typecheck`, `test` | Checks every package (CI runs these on each PR) |
| `pnpm format`                    | Formats the code; CI runs `pnpm format:check`   |
| `pnpm build`                     | Builds every package except the Android app     |
| `pnpm turbo test --filter api`   | Runs one task for one package                   |
| `pnpm infra:down`                | Stops the local stack and keeps its data        |
| `pnpm infra:ps`, `infra:logs`    | Shows the local stack's status or logs          |
| `pnpm db:generate`               | Writes a SQL migration from the Drizzle schema  |

## MinIO

MinIO is archived upstream and its public images are gone. [infra/minio/Dockerfile](infra/minio/Dockerfile) builds a
local image from the last official binary. It gets no security fixes, so it is for local development only.
