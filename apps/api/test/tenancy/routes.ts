// PLT-01 cross-tenant suite: every API route, classified. routes.test.ts fails if the app serves a
// route that is missing here, so a new endpoint can't ship without a decision on its tenant scope.
import type { INestApplication } from '@nestjs/common';

export interface TwoTenants {
  app: INestApplication;
  baseUrl: string;
  tenantA: string;
  tenantB: string;
}

export type RouteEntry =
  /** Serves no tenant data at all. Say why. */
  | { access: 'public'; reason: string }
  /**
   * Serves or changes tenant data. `crossTenant` must show that tenant A's caller gets none of
   * tenant B's data through this route; it returns the failures it finds.
   */
  | { access: 'tenant'; crossTenant: (env: TwoTenants) => Promise<string[]> };

/** Keyed by `METHOD /path`, with Nest's path syntax (`/stations/:id`). */
export const ROUTES: Record<string, RouteEntry> = {
  'GET /': { access: 'public', reason: 'Greeting for uptime checks; reads no data.' },
};
