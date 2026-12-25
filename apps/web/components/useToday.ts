'use client';

import { useCallback } from 'react';
import type { NotificationInbox } from '@dip-ledger/contracts';
import { ApiError, type Me } from '../lib/api';
import { can } from '../lib/session';
import { api } from './api-client';
import type { NeedsData } from './needs';
import { useData } from './useData';

export interface TodayData extends NeedsData {
  /** BR-SHF-08: the owner's limit, for the shift panel; null when it could not be read. */
  tier2Kobo: string | null;
}

/**
 * RPT-01, NOT-01: what Home and the notifications panel show. Each part is loaded only with the permission
 * it needs; the server checks it again. It loads again whenever a notification arrives.
 */
export function useToday(me: Me, inbox: NotificationInbox | null) {
  // A new notification (a count to decide, a mismatch, a decision made elsewhere) changes what needs the person.
  const latest = `${inbox?.items[0]?.id ?? ''}:${inbox?.unread ?? 0}`;
  const fetcher = useCallback(async (): Promise<TodayData> => {
    void latest;
    const [approvals, overview, devices, settings] = await Promise.all([
      can(me, 'shift.variance.approve.tier1') ? api.shiftApprovals() : [],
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
