'use client';

// BIL-08, BR-SUB-02, BR-SUB-03: what people see about the plan outside the billing page: a line above every page
// while something is wrong, and what the plan includes when it stops them.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { FEATURE_KEYS, FEATURE_NAMES, type FeatureKey } from '@dip-ledger/domain';
import type { Me } from '../lib/api';
import type { Entitlements } from '../lib/billing-api';
import { can } from '../lib/session';
import { formatLagosDay } from '../lib/time';
import { api } from './api-client';
import { Card } from './ui';

/** The API's reasons that a plan, and not the person, is what stands in the way. */
const PLAN_CODES = new Set(['PLAN_LIMIT_REACHED', 'FEATURE_NOT_IN_PLAN', 'SUBSCRIPTION_READ_ONLY']);
const LAST_DAYS = 7;
const DAY = 86_400_000;

/** What the line above the pages says, or null. Only the owner is told about money; everyone about read-only. */
export function bannerFor(
  plan: Pick<
    Entitlements,
    'status' | 'readOnly' | 'readOnlyAt' | 'suspended' | 'over' | 'viewOnly'
  >,
  owner: boolean,
  now: Date,
): { text: string; tone: 'bad' | 'warn' } | null {
  if (plan.suspended)
    return {
      tone: 'bad',
      text: `Dip Ledger has suspended this business. New shifts, tills, orders and price changes are stopped; what is open can close.${
        owner ? '' : ' The owner has an email with the reason.'
      }`,
    };
  if (plan.readOnly)
    return {
      tone: 'bad',
      text: `This business is read-only. New shifts, tills, orders and price changes are stopped; what is open can close.${
        owner ? '' : ' Ask the owner to pay for a plan.'
      }`,
    };
  if (!owner) return null;
  const until = plan.readOnlyAt ? new Date(plan.readOnlyAt) : null;
  if (until && plan.status === 'past_due')
    return {
      tone: 'bad',
      text: `Your plan is not paid. Pay before ${formatLagosDay(until)}, or the business becomes read-only.`,
    };
  if (until && plan.status === 'trialing' && until.getTime() - now.getTime() <= LAST_DAYS * DAY)
    return {
      tone: 'warn',
      text: `Your free trial ends on ${formatLagosDay(until)}. Choose a plan to go on working.`,
    };
  // BR-SUB-09: nothing stops, so it is said quietly and only to the one who can solve it.
  if (plan.over?.length || plan.viewOnly?.length)
    return {
      tone: 'warn',
      text: 'Your plan includes less than your business has now. See what it means and what you can do.',
    };
  return null;
}

export function PlanBanner({
  me,
  pathname,
  plan,
}: {
  me: Me;
  pathname: string;
  plan: Entitlements | null;
}) {
  const owner = can(me, 'subscription.manage');
  // BR-SUB-09: Products and Prices say it themselves, above the part that the plan has no more.
  const said = pathname === '/products' || pathname === '/prices';
  const banner = plan && bannerFor(said ? { ...plan, viewOnly: [] } : plan, owner, new Date());
  if (!banner) return null;
  return (
    <div className={`plan-banner no-print ${banner.tone}`} role="status">
      <span>{banner.text}</span>
      {owner && pathname !== '/billing' ? (
        <Link className="btn alt" href="/billing">
          Plan and billing
        </Link>
      ) : null}
    </div>
  );
}

/** "Your Starter plan includes Fuel shifts, 3 stations, 80 users and 24 devices." */
export function planText({ plan, features, limits, status }: Entitlements): string {
  const part = (key: string, one: string, many: string) => {
    const limit = limits[key];
    if (limit === null) return `unlimited ${many}`;
    return `${limit ?? '0'} ${limit === '1' ? one : many}`;
  };
  const named = FEATURE_KEYS.filter((key) => features?.[key]).map(
    (key) => `${FEATURE_NAMES[key]}, `,
  );
  return `Your ${status === 'trialing' ? 'trial' : `${plan?.name ?? ''} plan`} includes ${named.join('')}${part('stations', 'station', 'stations')}, ${part('users', 'user', 'users')} and ${part('devices', 'device', 'devices')}.`;
}

/** BIL-08: the plans, for whoever may change the plan; everyone else asks the owner. */
function Upgrade({ owner }: { owner: boolean }) {
  return owner ? <Link href="/billing">See the plans</Link> : 'Ask the owner to change the plan.';
}

/** BIL-08: at a limit or a missing feature, what the plan includes and where to change it. */
export function PlanHint({ code }: { code?: string | undefined }) {
  const stopped = code !== undefined && PLAN_CODES.has(code);
  const [seen, setSeen] = useState<{ plan: Entitlements; owner: boolean } | null>(null);
  useEffect(() => {
    if (!stopped) return;
    let live = true;
    Promise.all([api.billing.entitlements(), api.me()]).then(
      ([plan, me]) => live && setSeen({ plan, owner: can(me, 'subscription.manage') }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [stopped]);
  if (!stopped || !seen) return null;
  return (
    <p className="plan-hint">
      {code === 'SUBSCRIPTION_READ_ONLY' ? null : `${planText(seen.plan)} `}
      <Upgrade owner={seen.owner} />
    </p>
  );
}

const namesOf = (needs: readonly FeatureKey[]) =>
  needs.map((key) => FEATURE_NAMES[key]).join(' and ');
/** "Mart till is", "Fuel shifts are". */
const notIn = (needs: readonly FeatureKey[]) =>
  `${namesOf(needs)} ${needs.length > 1 || needs[0] === 'forecourt.shifts' ? 'are' : 'is'} not in your plan`;

/** BIL-08: a page opened by its address whose feature the plan does not have. */
export function NotInPlan({
  plan,
  needs,
  owner,
}: {
  plan: Entitlements;
  needs: readonly FeatureKey[];
  owner: boolean;
}) {
  return (
    <Card title={notIn(needs)}>
      <p className="plan-hint">
        {planText(plan)} <Upgrade owner={owner} />
      </p>
    </Card>
  );
}

/** BR-SUB-09: above a page, or a part of it, whose feature was taken out of the plan. */
export function ViewOnlyNote({ needs, owner }: { needs: readonly FeatureKey[]; owner: boolean }) {
  return (
    <div className="plan-banner warn no-print" role="note">
      <span>
        {notIn(needs)} any more. You can look at everything you recorded and export it, but nothing
        new can be recorded.{owner ? null : ' Ask the owner to change the plan.'}
      </span>
      {owner ? (
        <Link className="btn alt" href="/billing">
          See the plans
        </Link>
      ) : null}
    </div>
  );
}
