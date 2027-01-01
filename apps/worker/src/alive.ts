import { writeFileSync } from 'node:fs';

const EVERY_MS = 15_000;

/**
 * NFR-10: the worker answers no requests, so its container's health check looks at how old this file is
 * (infra/docker/Dockerfile). Without ALIVE_FILE, as on a PC, nothing is written.
 */
export function keepSayingAlive(file = process.env.ALIVE_FILE): void {
  if (!file) return;
  const write = () => writeFileSync(file, '');
  write();
  setInterval(write, EVERY_MS).unref();
}
