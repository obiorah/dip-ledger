import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// ADR 0023: how long the shop-stock pages take with 3,000 items and 100,000 ledger rows
// (`pnpm --filter api test:speed`). Apart from the normal suite: its figures are the machine's.
export default defineConfig({
  plugins: [swc.vite()],
  test: {
    include: ['test-speed/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/setup-env.ts'],
    testTimeout: 900_000,
    hookTimeout: 120_000,
  },
});
