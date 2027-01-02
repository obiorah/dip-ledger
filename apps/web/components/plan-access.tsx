'use client';

// BIL-08, BR-SUB-09: what the business's plan lets a page do. The API checks every request again.
import { createContext, useContext, type ReactNode } from 'react';
import type { FeatureKey } from '@dip-ledger/domain';
import type { Entitlements } from '../lib/billing-api';
import { featureAccess, type FeatureAccess } from '../lib/session';
import { NotInPlan, ViewOnlyNote } from './plan-hint';

interface Plan {
  plan: Entitlements;
  /** Whether the person may change the plan. */
  owner: boolean;
}

/** null until it is read, and where it could not be: then nothing is hidden. */
export const PlanContext = createContext<Plan | null>(null);
/** Whether the part of the page around a button is of a feature the plan has no more. */
const ViewOnlyContext = createContext(false);

export function PlanProvider({ value, children }: { value: Plan | null; children: ReactNode }) {
  return <PlanContext.Provider value={value}>{children}</PlanContext.Provider>;
}

/** What the plan gives of any one of these features. */
export function usePlanAccess(needs: readonly FeatureKey[] | undefined): FeatureAccess {
  return featureAccess(useContext(PlanContext)?.plan ?? null, needs);
}

/**
 * A page, or a part of one, that belongs to a feature. Not in the plan: it says so in its place. Taken out of
 * the plan: it shows with a line above it, and without what records anything (<Writes>).
 */
export function FeaturePart({
  needs,
  children,
}: {
  needs: readonly FeatureKey[] | undefined;
  children: ReactNode;
}) {
  const held = useContext(PlanContext);
  const access = featureAccess(held?.plan ?? null, needs);
  if (!held || !needs || access === 'all') return children;
  if (access === 'none') return <NotInPlan plan={held.plan} needs={needs} owner={held.owner} />;
  return (
    <ViewOnlyContext.Provider value={true}>
      <ViewOnlyNote needs={needs} owner={held.owner} />
      {children}
    </ViewOnlyContext.Provider>
  );
}

/** Whether this part of the page can only be looked at. */
export const useViewOnly = () => useContext(ViewOnlyContext);

/**
 * What makes or changes a record: left out where the plan has the feature no more. `needs` is for a part that
 * also shows on a page of no feature, such as the shift panel on Home.
 */
export function Writes({
  needs,
  children,
}: {
  needs?: readonly FeatureKey[];
  children: ReactNode;
}) {
  const access = usePlanAccess(needs);
  return useViewOnly() || access !== 'all' ? null : children;
}

/** A table without its column of buttons where the page can only be looked at. */
export function useReadColumns<T extends { action?: boolean }>(columns: T[]): T[] {
  return useViewOnly() ? columns.filter((column) => !column.action) : columns;
}
