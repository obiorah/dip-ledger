'use client';

import { useSearchParams } from 'next/navigation';
import { useContext } from 'react';
import type { FeatureKey } from '@dip-ledger/domain';
import { featureAccess } from '../lib/session';
import { PlanContext } from './plan-access';
import { useTabParam } from './useTabParam';

/**
 * BIL-08: the tabs of a page whose tabs belong to different features. One the plan never had is left out, and
 * says so when its address is opened. Gives the open tab, how to open another, and the tabs to show.
 */
export function usePlanTabs<T extends string>(
  keys: readonly T[],
  needs: Partial<Record<T, readonly FeatureKey[]>>,
): [T, (tab: T) => void, readonly T[]] {
  const plan = useContext(PlanContext)?.plan ?? null;
  const asked = useSearchParams().get('tab');
  const shown = keys.filter((key) => featureAccess(plan, needs[key]) !== 'none');
  const missing = keys.find((key) => key === asked && !shown.includes(key));
  const [tab, open] = useTabParam(missing ? [...shown, missing] : shown);
  return [tab, open, shown];
}
