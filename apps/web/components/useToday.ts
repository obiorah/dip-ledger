'use client';

import { useCallback } from 'react';
import type { NotificationInbox, Overview, OverviewTrend } from '@dip-ledger/contracts';
import { ApiError, type Me } from '../lib/api';
import { can } from '../lib/session';
import { api } from './api-client';
import type { NeedsData } from './needs';
import { useData } from './useData';
import { useLiveRefresh } from './useLiveRefresh';

export interface TodayData extends NeedsData {
  /** BR-SHF-08: the owner's limit, for the shift panel; null when it could not be read. */
  tier2Kobo: string | null;
}

/**
 * RPT-01, NOT-01: what Home and the notifications panel show. Each part is loaded only with the permission
 * it needs; the server checks it again. With an inbox it loads again whenever a notification arrives; Home follows the
 * records themselves (useLiveRefresh), so it gives none.
 */
export function useToday(me: Me, inbox: NotificationInbox | null) {
  // A new notification (a count to decide, a mismatch, a decision made elsewhere) changes what needs the person.
  const latest = `${inbox?.items[0]?.id ?? ''}:${inbox?.unread ?? 0}`;
  const fetcher = useCallback(async (): Promise<TodayData> => {
    void latest;
    const [approvals, overview, devices, settings] = await Promise.all([
      can(me, 'shift.variance.approve.tier1')
        ? api.shiftApprovals().catch((error: unknown) => {
            // BIL-08: a business without fuel shifts in its plan has none to approve.
            if (error instanceof ApiError && error.code === 'FEATURE_NOT_IN_PLAN') return [];
            throw error;
          })
        : [],
      can(me, 'reports.station.view')
        ? api.overview().catch((error: unknown) => {
            // RPT-01: a grant to stock reports only reads no cash figures (CTO answer of 25 Dec 2026).
            if (error instanceof ApiError && error.status === 403) return null;
            throw error;
          })
        : null,
      can(me, 'device.register') ? api.devices() : [],
      can(me, 'shift.variance.approve.tier1') ? api.settings().catch(() => null) : null,
    ]);
    return { approvals, overview, devices, tier2Kobo: settings?.varianceTier2Kobo ?? null };
  }, [me, latest]);
  return useData(fetcher);
}

/** RPT-01: the overview of a day of the past; nothing while today is shown. */
export function usePastDay(day: string | null, mayReport: boolean) {
  const fetcher = useCallback(
    async (): Promise<Overview | null> => (day && mayReport ? api.overview(day) : null),
    [day, mayReport],
  );
  const loaded = useData(fetcher);
  // The day before this one stays in the data until the new one arrives.
  return { ...loaded, data: loaded.data?.tradingDay === day ? loaded.data : null };
}

/** RPT-01: Sales by day and the week, for the person's stations or the picked one; refreshed as Home's figures are. */
export function useTrend(day: string | null, station: string | null, wanted: boolean) {
  const fetcher = useCallback(
    async (): Promise<OverviewTrend | null> =>
      wanted ? api.overviewTrend(day ?? undefined, station ?? undefined) : null,
    [day, station, wanted],
  );
  const loaded = useData(fetcher);
  useLiveRefresh(loaded.refresh);
  return loaded;
}
