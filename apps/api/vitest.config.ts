import swc from 'unplugin-swc';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const station = (file: string) =>
  fileURLToPath(new URL(`../station/src/testing/${file}`, import.meta.url));

export default defineConfig({
  // SWC emits the decorator metadata Nest's dependency injection needs.
  plugins: [swc.vite()],
  // NFR-02: the station app's own code runs in a test here (test/sync/phone.ts), without its native parts.
  resolve: {
    alias: {
      '@powersync/react-native': station('powersync-fake.ts'),
      expo: station('expo-none.ts'),
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/setup-env.ts'],
    // Nest loads its modules lazily, so the first boot on a cold disk can pass Vitest's 5 s default.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
