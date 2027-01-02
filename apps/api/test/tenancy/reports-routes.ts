// PLT-01 cross-tenant checks for the Reports list and the report frame (RPT-07, RPT-12, RPT-14). routes.ts
// spreads them in. Tenant A's owner and manager ask for every station, and for B's station by id.
import { withClient } from '@dip-ledger/db/testing';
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

    'POST /reports/:key/exports': {
      access: 'tenant',
      crossTenant: async (env) => {
        const day = today();
        const what = 'POST /reports/:key/exports';
        const ask = (stationId: string) =>
          env.ownerA.post('/reports/payment-mix/exports', {
            stationId,
            from: day,
            to: day,
            format: 'xlsx',
          });
        return [
          ...(await clean(await ask(env.a.stationId), env.b, what)),
          ...(await refused(await ask(env.b.stationId), env.b, what)),
        ];
      },
    },

    'GET /business-exports': {
      access: 'tenant',
      crossTenant: async (env) =>
        clean(await env.ownerA.get('/business-exports'), env.b, 'GET /business-exports'),
    },
    'POST /business-exports': {
      access: 'tenant',
      // What is in the file: test/business-export.
      crossTenant: async (env) =>
        clean(await env.ownerA.post('/business-exports', {}), env.b, 'POST /business-exports'),
    },
    'POST /business-exports/:id/file': {
      access: 'tenant',
      crossTenant: async (env) => {
        const [row] = await withClient(
          env.adminUrl,
          async (admin) =>
            (
              await admin.query<{ id: string }>(
                `INSERT INTO business_exports (tenant_id, requested_by, status, filename, expires_at)
                 VALUES ($1, $2, 'ready', 'of-b.zip', now() + interval '1 day') RETURNING id`,
                [env.b.tenantId, env.b.owner.userId],
              )
            ).rows,
        );
        return refused(
          await env.ownerA.post(`/business-exports/${row!.id}/file`, {}),
          env.b,
          'POST /business-exports/:id/file',
        );
      },
    },

    'GET /reports/exports/:id': exportOfB((id) => `/reports/exports/${id}`),
    'GET /reports/exports/:id/file': exportOfB((id) => `/reports/exports/${id}/file`),
  };

  /** B's owner has an export ready; A's people cannot open it by its id. */
  function exportOfB(path: (id: string) => string): RouteEntry {
    return {
      access: 'tenant',
      crossTenant: async (env) => {
        const [row] = await withClient(
          env.adminUrl,
          async (admin) =>
            (
              await admin.query<{ id: string }>(
                `INSERT INTO report_exports (tenant_id, requested_by, report_key, station_id, from_day, to_day,
                   format, status, filename, expires_at)
                 VALUES ($1, $2, 'payment-mix', $3, $4, $4, 'pdf', 'ready', 'of-b.pdf', now() + interval '1 day')
                 RETURNING id`,
                [env.b.tenantId, env.b.owner.userId, env.b.stationId, today()],
              )
            ).rows,
        );
        const failures: string[] = [];
        for (const caller of [env.ownerA, env.managerA])
          failures.push(
            ...(await refused(await caller.get(path(row!.id)), env.b, `GET ${path(':id')}`)),
          );
        return failures;
      },
    };
  }
}
