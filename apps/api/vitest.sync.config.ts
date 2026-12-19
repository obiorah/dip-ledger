import { defineConfig } from 'vitest/config';

// DEV-08: tests against a running PowerSync and a seeded database (`pnpm test:sync`). Apart from the
// normal suite, which makes its own database that PowerSync does not replicate.
export default defineConfig({
  test: {
    include: ['test-sync/**/*.test.ts'],
    testTimeout: 200_000,
    hookTimeout: 60_000,
  },
});
