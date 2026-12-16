import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Each run creates and migrates its own database, which is slow on a cold local stack.
  test: { include: ['src/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 60_000 },
});
