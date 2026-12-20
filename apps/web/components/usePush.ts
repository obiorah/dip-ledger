'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Me } from '../lib/api';
import { resumePush, startPush, stopPush, thisBrowser, type PushState } from '../lib/push';
import { api } from './api-client';

/** NOT-07: whether this browser gets the person's push messages, and turning that on or off. */
export function usePush(me: Me | null) {
  const [push, setPush] = useState<PushState | null>(null);
  const userId = me?.user?.id ?? null;
  const tenantId = me?.activeTenantId ?? null;

  useEffect(() => {
    if (!userId || !tenantId) return;
    let live = true;
    resumePush(api, thisBrowser(), userId).then(
      (state) => live && setPush(state),
      // Not worth an error on every page: the notifications page offers it again next time.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [userId, tenantId]);

  const turnPush = useCallback(
    async (on: boolean) => {
      const browser = thisBrowser();
      if (!browser || !userId) return;
      const state = await (on ? startPush(api, browser, userId) : stopPush(api, browser));
      setPush(state);
      if (on && state !== 'on') throw new Error('The browser did not allow push messages.');
    },
    [userId],
  );
  return { push, turnPush };
}
