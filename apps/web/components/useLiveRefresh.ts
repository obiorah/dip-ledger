'use client';

import { useEffect } from 'react';
import { liveRefresh } from '../lib/live-refresh';
import { useOffice } from './BackOffice';

/** PERF-5: loads again while the page is open, soon after something was recorded in the business. */
export function useLiveRefresh(refresh: () => unknown) {
  const { records } = useOffice();
  useEffect(() => {
    const live = liveRefresh(document, refresh, records.connected);
    const leave = records.listen(live.changed);
    return () => {
      leave();
      live.stop();
    };
  }, [refresh, records]);
}
