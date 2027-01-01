// PLT-01 cross-tenant checks for the Reports list and the report frame (RPT-07, RPT-12, RPT-14). routes.ts
// spreads them in. Tenant A's owner and manager ask for every station, and for B's station by id.
import { tradingDayOf } from '@dip-ledger/domain';
import type { RouteChecks } from './mart-routes.js';
import type { RouteEntry, TwoTenants } from './routes.js';

/** The trading day now, as the seeded tenants keep it (06:00 Lagos). */
const today = () => tradingDayOf(new Date(), '06:00');

export function reportRoutes(
  { clean, refused }: Pick<RouteChecks, 'clean' | 'refused'>,
  shiftOfB: (env: TwoTenants) => Promise<unknown>,
): Record<string, RouteEntry> {
  return {
    'GET /reports': {
      access: 'tenant',
      crossTenant: async (env) => {
        const failures: string[] = [];
        for (const caller of [env.ownerA, env.managerA]) {
          failures.push(...(await clean(await caller.get('/reports'), env.b, 'GET /reports')));
        }
        return failures;
      },
    },

    'GET /reports/:key': {
      access: 'tenant',
      crossTenant: async (env) => {
        await shiftOfB(env);
        const day = today();
        const what = 'GET /reports/:key';
        const failures: string[] = [];
        for (const caller of [env.ownerA, env.managerA]) {
          // Every station A's caller may open: none of B's.
          failures.push(
            ...(await clean(
              await caller.get(`/reports/payment-mix?from=${day}&to=${day}`),
              env.b,
              what,
            )),
          );
          // B's station by id is no such station.
          failures.push(
            ...(await refused(
              await caller.get(
                `/reports/payment-mix?stationId=${env.b.stationId}&from=${day}&to=${day}`,
              ),
              env.b,
              what,
            )),
          );
        }
        return failures;
      },
    },

    'GET /reports/:key/export': {
      access: 'tenant',
      crossTenant: async (env) => {
        await shiftOfB(env);
        const day = today();
        const what = 'GET /reports/:key/export';
        const failures: string[] = [];
        for (const format of ['xlsx', 'pdf']) {
          failures.push(
            ...(await clean(
              await env.ownerA.get(
                `/reports/payment-mix/export?stationId=${env.a.stationId}&from=${day}&to=${day}&format=${format}`,
              ),
              env.b,
              what,
            )),
          );
          for (const caller of [env.ownerA, env.managerA]) {
            failures.push(
              ...(await refused(
                await caller.get(
                  `/reports/payment-mix/export?stationId=${env.b.stationId}&from=${day}&to=${day}&format=${format}`,
                ),
                env.b,
                what,
              )),
            );
          }
        }
        return failures;
      },
    },
  };
}
