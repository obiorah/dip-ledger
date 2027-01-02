import Image from 'next/image';
import Link from 'next/link';
import { useId } from 'react';
import type { Me } from '../lib/api';
import {
  isCurrent,
  menuFor,
  PAGE_FEATURES,
  roleText,
  SETTINGS,
  type MenuItem,
  type PlanFeatures,
} from '../lib/session';
import { Icon } from './Icon';
import type { SamplePlan } from './sample';

function Item({
  item,
  count,
  plan,
}: {
  item: MenuItem;
  count?: number | null;
  /** ONB-05: the plan this page needs, when the owner's own has it not. BR-SUB-09: or that it is to look at only. */
  plan?: string | null;
}) {
  return (
    <Link href={item.href} className="nav" aria-current={item.current ? 'page' : undefined}>
      <Icon name={item.icon} />
      <span className="grow">{item.label}</span>
      {plan ? <span className="plan-tag">{plan}</span> : null}
      {count ? (
        <span className="count" aria-label={`${count} waiting`}>
          {count}
        </span>
      ) : null}
    </Link>
  );
}

/**
 * NFR-25: the side menu, the same on a wide screen and in the phone drawer. PLT-08: with several
 * businesses the box under the logo is the business switcher. Settings and Sign out are for everyone.
 */
export function SideMenu({
  me,
  pathname,
  scope,
  waiting,
  plan,
  sample,
  onChooseBusiness,
  onSignOut,
}: {
  me: Me;
  pathname: string;
  /** The station, or "All 4 stations". */
  scope: string;
  /** SHF-11: shifts whose difference waits for a decision or a recount, at the stations this person sees. */
  waiting: number | null;
  /** BIL-08: what the plan includes; null shows every page. */
  plan?: PlanFeatures | null;
  /** ONB-05: in sample data, its plan and what the owner's own lacks. */
  sample?: SamplePlan | null;
  onChooseBusiness: (tenantId: string) => void;
  onSignOut: () => void;
}) {
  const id = useId();
  const { home, groups } = menuFor(me, pathname, plan);
  const business = me.businesses.find((one) => one.id === me.activeTenantId) ?? me.businesses[0];
  return (
    <>
      <Link href="/" aria-label="Dip Ledger home" className="side-logo">
        <Image
          className="logo"
          src="/brand/dipledger-logo.svg"
          alt="Dip Ledger"
          width={115}
          height={34}
          priority
          unoptimized
        />
      </Link>
      <div className="tenant">
        {me.businesses.length > 1 ? (
          <select
            aria-label="Business"
            value={me.activeTenantId ?? ''}
            onChange={(event) => onChooseBusiness(event.target.value)}
          >
            {me.businesses.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        ) : (
          <div className="tenant-name">{business?.name}</div>
        )}
        <div className="muted sm">{scope}</div>
      </div>
      <div>
        <Item item={home} />
      </div>
      {groups.map((group) => (
        <div key={group.title} role="group" aria-labelledby={`${id}-${group.title}`}>
          <h3 id={`${id}-${group.title}`}>{group.title}</h3>
          {group.items.map((item) => (
            <Item
              key={item.href}
              item={item}
              count={item.href === '/shifts' ? waiting : null}
              plan={
                item.viewOnly
                  ? 'View only'
                  : sample &&
                      PAGE_FEATURES[item.href]?.every((feature) => sample.lacks.includes(feature))
                    ? sample.name
                    : null
              }
            />
          ))}
        </div>
      ))}
      <div className="side-foot">
        <Item item={{ ...SETTINGS, current: isCurrent(SETTINGS.href, pathname) }} />
        <div className="who">{me.user?.name}</div>
        <div className="muted sm">{roleText(me)}</div>
        <button type="button" className="nav signout" onClick={onSignOut}>
          Sign out
        </button>
      </div>
    </>
  );
}
