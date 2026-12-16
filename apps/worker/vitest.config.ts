import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // SWC emits the decorator metadata Nest's dependency injection needs.
  plugins: [swc.vite()],
  // Nest loads its modules lazily, so the first boot on a cold disk can pass Vitest's 5 s default.
  test: { include: ['test/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 30_000 },
});
