import { Inject, Injectable } from '@nestjs/common';
import {
  billingBills,
  eq,
  stations,
  subscriptions,
  tenants,
  type ConsoleDatabase,
} from '@dip-ledger/db';
import {
  INTERVAL_MONTHS,
  metricMonths,
  monthMetrics,
  type BusinessHistory,
  type PaidBill,
} from '@dip-ledger/domain';
import type { PlatformMetrics } from '@dip-ledger/contracts';
import { CONSOLE_DATABASE } from './console-database.js';

const MONTHS = 12;
/** A whole period; stations, upgrade and addon add to one that runs. */
const WHOLE = new Set(['subscribe', 'renewal']);

/** ADM-07. Worked out in memory from every paid bill, which a few thousand businesses fit easily. */
@Injectable()
export class MetricsService {
  constructor(@Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null) {}

  read(now = new Date()): Promise<PlatformMetrics> {
    return this.database!.tx(async (tx) => {
      const rows = await tx
        .select({
          id: tenants.id,
          createdAt: tenants.createdAt,
          trialEndsAt: subscriptions.trialEndsAt,
          status: subscriptions.status,
          suspendedAt: subscriptions.suspendedAt,
        })
        .from(tenants)
        .innerJoin(subscriptions, eq(subscriptions.tenantId, tenants.id));
      const bills = new Map<string, PaidBill[]>();
      for (const row of await tx
        .select({
          tenantId: billingBills.tenantId,
          kind: billingBills.kind,
          terms: billingBills.terms,
          netKobo: billingBills.netKobo,
          madeAt: billingBills.createdAt,
          paidAt: billingBills.paidAt,
        })
        .from(billingBills)
        .where(eq(billingBills.status, 'paid')))
        push(bills, row.tenantId, {
          whole: WHOLE.has(row.kind),
          netKobo: row.netKobo,
          months: INTERVAL_MONTHS[row.terms.interval],
          startsAt: new Date(row.terms.periodStartsAt),
          endsAt: new Date(row.terms.periodEndsAt),
          madeAt: row.madeAt,
          paidAt: row.paidAt ?? row.madeAt,
        });
      const places = new Map<string, { createdAt: Date; archivedAt: Date | null }[]>();
      for (const { tenantId, ...station } of await tx
        .select({
          tenantId: stations.tenantId,
          createdAt: stations.createdAt,
          archivedAt: stations.archivedAt,
        })
        .from(stations))
        push(places, tenantId, station);

      const businesses = rows.map((row): BusinessHistory => ({
        createdAt: row.createdAt,
        trialEndsAt: row.trialEndsAt,
        cancelled: row.status === 'cancelled',
        suspendedAt: row.suspendedAt,
        bills: bills.get(row.id) ?? [],
        stations: places.get(row.id) ?? [],
      }));
      const first = rows.reduce<Date | null>(
        (least, row) => (least && least <= row.createdAt ? least : row.createdAt),
        null,
      );
      return {
        months: metricMonths(first, now, MONTHS).map((month) => {
          const { mrrKobo, lostKobo, ...rest } = monthMetrics(businesses, month, now);
          return { ...rest, mrrKobo: String(mrrKobo), lostKobo: String(lostKobo) };
        }),
      };
    });
  }
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
