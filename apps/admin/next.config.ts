import { join } from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The image of staging and production (infra/docker/Dockerfile) takes only the files that a page uses.
  ...(process.env.NEXT_OUTPUT === 'standalone'
    ? { output: 'standalone', outputFileTracingRoot: join(import.meta.dirname, '../..') }
    : {}),
  // Stops `next dev` writing an AGENTS.md here: CLAUDE.md is the only agent instruction file.
  agentRules: false,
  // NFR-04: no page of ours stands in another's, takes its addresses from elsewhere or sends a form anywhere else.
  headers: () =>
    Promise.resolve([
      {
        source: '/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
          },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
        ],
      },
    ]),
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
