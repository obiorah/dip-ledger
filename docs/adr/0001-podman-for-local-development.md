# 0001: Podman runs the local stack

- Status: accepted by the product owner
- Date: 14 December 2026

## Context

The local stack was planned on Docker. The development PC runs Windows 11 21H2 (build 22000). Docker Desktop
needs 23H2 (build 22631) or later, and Podman 5.7 is already installed there.

## Decision

Local development uses Podman. `pnpm infra:up` runs `podman compose`, which hands the file to Docker Compose.

Hosting does not change: staging and production still run Docker on Dokploy, and CI runs on GitHub's runners.

## Consequences

- `infra/docker-compose.yml` stays plain Compose, with full image names, so either engine can run it. Anyone on
  Docker sets `CONTAINER_ENGINE=docker`.
- Podman on Windows runs in a VM. After a reboot, start it with `podman machine start`.
- Testcontainers has not been tried on Podman yet. The first integration tests must prove it, or use the Compose
  Postgres locally.
