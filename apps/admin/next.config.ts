import { join } from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The image of staging and production (infra/docker/Dockerfile) takes only the files that a page uses.
  ...(process.env.NEXT_OUTPUT === 'standalone'
    ? { output: 'standalone', outputFileTracingRoot: join(import.meta.dirname, '../..') }
    : {}),
  // Stops `next dev` writing an AGENTS.md here: CLAUDE.md is the only agent instruction file.
  agentRules: false,
  // The browser calls the API directly, so its public URL is built into the client bundle.
  env: {
    API_URL: process.env.API_URL ?? '',
    // NFR-13: where errors go, and of which version they are. Empty: nowhere.
    GLITCHTIP_DSN: process.env.GLITCHTIP_DSN ?? '',
    RELEASE: process.env.RELEASE ?? '',
    APP_ENVIRONMENT: process.env.APP_ENVIRONMENT ?? '',
  },
};

export default nextConfig;
