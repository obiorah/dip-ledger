'use client';

// BIL-03, BIL-09, BIL-14: the parts of the billing page. Prices are shown without VAT and say so (Obiorah, 1 Jan 2027).
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type {
  BillAmounts,
  BillingOverview,
  BillingQuote,
  PlanOffer,
  QuotePlanInput,
  TransferDetails,
} from '@dip-ledger/contracts';
import {
  callLink,
  FEATURE_KEYS,
  FEATURE_NAMES,
  LIMIT_KEYS,
  LIMIT_NAMES,
  hasRoomFor,
  showPhone,
  whatsAppLink,
} from '@dip-ledger/domain';
import type { PayMethod } from '../lib/billing-api';
import { naira } from '../lib/setup';
import { formatLagosDay } from '../lib/time';
import { api } from './api-client';
import { Chip, DataTable, ErrorNote, Loading, type ChipTone, type Column } from './ui';
import { errorText } from './useData';

type Interval = NonNullable<BillingOverview['interval']>;
type Bill = BillingOverview['toPay'][number];

export const INTERVALS: readonly { value: Interval; label: string; note: string }[] = [
  { value: 'monthly', label: 'Monthly', note: '' },
  { value: 'quarterly', label: 'Every 3 months', note: '5% off' },
  { value: 'annual', label: 'Yearly', note: '2 months free' },
];
const intervalText = (interval: Interval | null) =>
  INTERVALS.find((each) => each.value === interval)?.label.toLowerCase() ?? '';
const day = (at: string) => formatLagosDay(new Date(at));
/** What ends at midnight still works on the day before. */
const before = (at: string) => new Date(Date.parse(at) - 1).toISOString();
const stationsText = (n: number) => `${n} ${n === 1 ? 'station' : 'stations'}`;

const STATUS: Record<string, { tone: ChipTone; text: string }> = {
  trialing: { tone: 'open', text: 'Free trial' },
  active: { tone: 'closed', text: 'Active' },
  past_due: { tone: 'wait', text: 'Not paid' },
  read_only: { tone: 'stale', text: 'Read-only' },
  cancelled: { tone: 'stale', text: 'Ended' },
  suspended: { tone: 'stale', text: 'Suspended' },
};

/** The first lines of the page: where the business stands, in words. */
export function standing(view: BillingOverview): string {
  if (view.suspended)
    return `Dip Ledger has suspended this business: ${view.suspended.reason}. No new shifts, tills, orders or price changes. Your records are kept and reports work. You are not charged meanwhile. Answer our email if you think this is wrong.`;
  if (view.status === 'trialing' && view.trialEndsAt)
    return `Your free trial runs until ${day(view.trialEndsAt)}. Choose a plan before then to go on working.`;
  if (view.status === 'past_due' && view.readOnlyAt)
    return `The last renewal was not paid. Pay before ${day(view.readOnlyAt)}, or the business becomes read-only.`;
  if (view.readOnly)
    return 'The business is read-only: no new shifts, tills, orders or price changes. Your records are kept and reports work. Everything opens again within a minute of your payment.';
  if (view.cancelAtPeriodEnd && view.periodEndsAt)
    return `Your plan ends on ${day(view.periodEndsAt)} and will not be renewed.`;
  return view.periodEndsAt ? `Paid until ${day(view.periodEndsAt)}.` : 'No payment is due.';
}

export function PlanNow({ view }: { view: BillingOverview }) {
  const { tone, text } = STATUS[view.suspended ? 'suspended' : view.status] ?? {
    tone: 'plain' as const,
    text: view.status,
  };
  const method = view.paymentMethod;
  return (
    <>
      <p className="plan-standing">
        <Chip tone={tone}>{text}</Chip> {standing(view)}
      </p>
      <dl className="facts">
        <div>
          <dt className="muted">Plan</dt>
          <dd>
            {view.plan.name}, version {view.plan.version}
            {view.interval ? `, paid ${intervalText(view.interval)}` : ''}
          </dd>
        </div>
        <div>
          <dt className="muted">Price</dt>
          <dd>
            <span className="num">{naira(view.plan.pricePerStationKobo)}</span> a station a month,
            plus VAT
          </dd>
        </div>
        <div>
          <dt className="muted">Stations</dt>
          <dd>
            {stationsText(view.stations)}
            {view.paidStations !== null && view.paidStations !== view.stations
              ? `, ${view.paidStations} paid for in this period`
              : ''}
          </dd>
        </div>
        <div>
          <dt className="muted">Next payment</dt>
          <dd>
            {view.nextPayment ? (
              <>
                <span className="num">{naira(view.nextPayment.totalKobo)}</span> with VAT, on{' '}
                {day(view.nextPayment.at)}
              </>
            ) : (
              'None'
            )}
          </dd>
        </div>
        <div>
          <dt className="muted">Pays with</dt>
          <dd>
            {method
              ? [
                  method.channel === 'card'
                    ? (method.brand ?? 'Card').replace(/^./, (c) => c.toUpperCase())
                    : (method.bank ?? 'Bank account'),
                  method.last4 ? `ending ${method.last4}` : '',
                  method.expires ? `(until ${method.expires})` : '',
                ]
                  .filter(Boolean)
                  .join(' ')
              : 'No saved card or bank account'}
          </dd>
        </div>
        {view.coupon ? (
          <div>
            <dt className="muted">Coupon</dt>
            <dd>
              {view.coupon.code}: {couponText(view.coupon)} for {view.coupon.monthsLeft} more{' '}
              {view.coupon.monthsLeft === 1 ? 'month' : 'months'}
            </dd>
          </div>
        ) : null}
        {view.overrides.map((extra) => (
          <div key={extra.text + extra.expiresAt}>
            <dt className="muted">Extra from Dip Ledger</dt>
            <dd>
              {extra.text}
              {extra.expiresAt ? `, until ${day(before(extra.expiresAt))}` : ''} ({extra.reason})
            </dd>
          </div>
        ))}
        {view.change ? (
          <div>
            <dt className="muted">
              Your plan changes on {day(view.change.at)}, to {view.change.plan.name}
            </dt>
            <dd>
              {[...view.change.losses, ...view.change.gains].map((item) => (
                <div key={item}>{item}</div>
              ))}
            </dd>
          </div>
        ) : null}
        {view.next && view.periodEndsAt ? (
          <div>
            <dt className="muted">Changes on {day(view.periodEndsAt)}</dt>
            <dd>
              To {view.next.plan.name}, paid {intervalText(view.next.interval)}
            </dd>
          </div>
        ) : null}
      </dl>
    </>
  );
}

const couponText = (coupon: NonNullable<BillingOverview['coupon']>) =>
  coupon.kind === 'percent'
    ? `${(coupon.percentBp ?? 0) / 100}% off`
    : `${naira(coupon.amountKobo ?? '0')} off a month`;

/** "-₦20,000.00" for a discount. */
const signed = (kobo: string) => (kobo.startsWith('-') ? `-${naira(kobo.slice(1))}` : naira(kobo));

/** The lines of a bill or a quote, with VAT as its own line. */
export function Amounts({ of }: { of: BillAmounts }) {
  return (
    <ul className="bill-lines">
      {of.lines.map((line, i) => (
        <li key={i}>
          <span>{line.label}</span>
          <span className="num">{signed(line.amountKobo)}</span>
        </li>
      ))}
      <li>
        <span>VAT, {of.vatRateBp / 100}%</span>
        <span className="num">{naira(of.vatKobo)}</span>
      </li>
      <li className="bill-total">
        <span>Total</span>
        <span className="num">{naira(of.totalKobo)}</span>
      </li>
    </ul>
  );
}

/** BIL-03: where to send the money. */
export function TransferCard({ total, to }: { total: string; to: TransferDetails }) {
  return (
    <div className="transfer">
      <p>
        Send exactly <strong className="num">{naira(total)}</strong> and write the reference on the
        transfer. Your plan starts once we have seen the money.
      </p>
      <dl className="facts">
        {(
          [
            ['Bank', to.bankName],
            ['Account name', to.accountName],
            ['Account number', to.accountNumber],
            ['Reference', to.reference],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="muted">{label}</dt>
            <dd className="strong">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const METHODS: Record<PayMethod, string> = {
  saved: 'Saved card or account',
  card: 'Card',
  direct_debit: 'Direct debit from a bank account',
  transfer: 'Bank transfer',
};

/** Ways to pay something: the saved one first, and a transfer only for a yearly plan (BIL-03). */
export function methodsFor(view: BillingOverview, interval: Interval): PayMethod[] {
  return [
    ...(view.ready && view.paymentMethod ? (['saved'] as const) : []),
    ...(view.ready ? (['card', 'direct_debit'] as const) : []),
    ...(view.transferReady && interval === 'annual' ? (['transfer'] as const) : []),
  ];
}

function MethodField({
  methods,
  value,
  onChange,
}: {
  methods: readonly PayMethod[];
  value: PayMethod;
  onChange: (method: PayMethod) => void;
}) {
  return (
    <label className="form-field">
      Pay with
      <select
        className="field"
        value={value}
        onChange={(event) => onChange(event.target.value as PayMethod)}
      >
        {methods.map((method) => (
          <option key={method} value={method}>
            {METHODS[method]}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A bill that is open: a failed renewal, or stations added since. */
export function OpenBill({
  bill,
  view,
  busy,
  onPay,
}: {
  bill: Bill;
  view: BillingOverview;
  busy: boolean;
  onPay: (method: PayMethod) => void;
}) {
  const methods = methodsFor(view, bill.interval);
  const [chosen, setMethod] = useState<PayMethod | null>(null);
  const method = chosen && methods.includes(chosen) ? chosen : (methods[0] ?? 'card');
  return (
    <div className="open-bill">
      <Amounts of={{ ...bill, vatRateBp: view.vatRateBp }} />
      {bill.lastFailure ? (
        <p className="error-text">The last try did not go through: {bill.lastFailure}</p>
      ) : null}
      {bill.transfer ? <TransferCard total={bill.totalKobo} to={bill.transfer} /> : null}
      {bill.processing ? (
        <p className="muted">Your bank is still working on a payment. We check it every minute.</p>
      ) : methods.length > 0 ? (
        <div className="form-row">
          <MethodField methods={methods} value={method} onChange={setMethod} />
          <button type="button" className="btn" disabled={busy} onClick={() => onPay(method)}>
            Pay {naira(bill.totalKobo)}
          </button>
        </div>
      ) : (
        <NotOpen />
      )}
      {!view.ready && methods.length > 0 ? <NotOpen /> : null}
    </div>
  );
}

const NotOpen = () => <p className="muted">Online payment is not set up yet.</p>;

const MAKE_ROOM: Record<string, { href: string; what: string }> = {
  stations: { href: '/stations', what: 'Archive a station' },
  users: { href: '/staff', what: 'Deactivate people who have left' },
  devices: { href: '/devices', what: 'Remove a device' },
};

/** BR-SUB-09: what is above the plan, and what was taken out of it. Empty when everything fits. */
export function overPlan(view: Pick<BillingOverview, 'limits' | 'viewOnly' | 'storageBytes'>) {
  const storage = view.limits.find(({ key }) => key === 'storage_gb')?.allowed ?? null;
  return {
    /** BIL-14: the gigabytes of the plan, when the photos fill them. */
    storage:
      storage !== null &&
      view.storageBytes !== '0' &&
      !hasRoomFor(BigInt(view.storageBytes), 1n, BigInt(storage))
        ? storage
        : null,
    limits: view.limits.filter(
      ({ allowed, used }) => allowed !== null && used !== null && BigInt(used) > BigInt(allowed),
    ),
    features: view.viewOnly,
  };
}

/** BR-SUB-09: nothing is deleted or switched off; the owner sees what is over and how to solve it. */
export function OverPlan({ view }: { view: BillingOverview }) {
  const { storage, limits, features } = overPlan(view);
  return (
    <ul className="over-plan">
      {limits.map(({ key, used, allowed }) => {
        const name = LIMIT_NAMES[key as keyof typeof LIMIT_NAMES] ?? key;
        const room = MAKE_ROOM[key];
        return (
          <li key={key}>
            <strong>
              {name}: {used} now, {allowed} in your plan
            </strong>
            <p>
              All of them go on working, but you can’t add more until you are within the plan.{' '}
              {room ? <Link href={room.href}>{room.what}</Link> : null}
              {room ? ', or choose a plan with more below.' : 'Choose a plan with more below.'}
            </p>
          </li>
        );
      })}
      {storage === null ? null : (
        <li>
          <strong>
            Storage: {gigabytes(view.storageBytes)} now, {storage} GB in your plan
          </strong>
          <p>
            Every photo is kept, but a new one is not. Choose a plan with more below. Records
            themselves are always saved.
          </p>
        </li>
      )}
      {features.map((key) => (
        <li key={key}>
          <strong>
            {FEATURE_NAMES[key as keyof typeof FEATURE_NAMES] ?? key}: not in your plan any more
          </strong>
          <p>
            Everything you recorded is kept, and you can look at it and export it. Nothing new can
            be recorded until you choose a plan or an add-on that has it.
          </p>
        </li>
      ))}
    </ul>
  );
}

/** BIL-14: every feature and limit, with what is used now. */
export function Included({ view }: { view: BillingOverview }) {
  const features = FEATURE_KEYS.map((key) => ({
    key,
    name: FEATURE_NAMES[key],
    allowed: view.features[key] ? 'Included' : 'Not included',
    used: 'Not counted',
  }));
  const limits = LIMIT_KEYS.map((key) => {
    const limit = view.limits.find((each) => each.key === key);
    return {
      key,
      name: LIMIT_NAMES[key],
      allowed: limitText(key, limit?.allowed),
      used: key === 'storage_gb' ? gigabytes(view.storageBytes) : (limit?.used ?? 'Not in use yet'),
    };
  });
  return (
    <DataTable
      caption="What your plan includes"
      columns={[
        { label: 'Includes', cell: (row) => row.name, title: true },
        { label: 'Your business may use', cell: (row) => row.allowed },
        { label: 'In use now', cell: (row) => row.used },
      ]}
      rows={[...features, ...limits]}
      rowKey={(row) => row.key}
      empty="Nothing is included yet."
    />
  );
}

const MEGABYTE = 1_000_000n;

/** BIL-14: bytes as people read a plan's storage: "1.2 GB", "340 MB". Rounded up, so it never says too little. */
export function gigabytes(bytes: string): string {
  const mega = (BigInt(bytes) + MEGABYTE - 1n) / MEGABYTE;
  if (mega < 1000n) return `${mega} MB`;
  const tenths = (mega + 99n) / 100n;
  return `${tenths / 10n}${tenths % 10n === 0n ? '' : `.${tenths % 10n}`} GB`;
}

export function limitText(key: string, value: string | null | undefined): string {
  if (value === null) return 'Unlimited';
  if (value === undefined || value === '0') return 'Not included';
  if (key === 'ai_monthly_cap_kobo') return naira(value);
  if (key === 'storage_gb') return `${value} GB`;
  return value;
}

/** BIL-14: the plans side by side. Limits are per station where the plan counts them so. */
export function ComparePlans({
  view,
  onChoose,
}: {
  view: BillingOverview;
  onChoose: (plan: PlanOffer) => void;
}) {
  const perStation = new Set(['users', 'devices', 'ai_monthly_cap_kobo']);
  const limit = (key: (typeof LIMIT_KEYS)[number]): Column<PlanOffer> => ({
    label: perStation.has(key) ? `${LIMIT_NAMES[key]} a station` : LIMIT_NAMES[key],
    cell: (plan) => limitText(key, plan.limits[key]),
  });
  const mine = (plan: PlanOffer) => plan.key === view.plan.key && view.interval !== null;
  return (
    <DataTable
      caption="Plans"
      selected={mine}
      columns={[
        {
          label: 'Plan',
          title: true,
          cell: (plan) => (
            <>
              <span className="strong">{plan.name}</span>{' '}
              {mine(plan) ? <Chip tone="closed">Your plan</Chip> : null}
            </>
          ),
        },
        {
          label: 'A station a month',
          figure: true,
          cell: (plan) => (
            <>
              {naira(plan.pricePerStationKobo)} <span className="muted sm">plus VAT</span>
            </>
          ),
        },
        ...FEATURE_KEYS.map((key): Column<PlanOffer> => ({
          label: FEATURE_NAMES[key],
          cell: (plan) => (plan.features[key] ? 'Yes' : 'No'),
        })),
        limit('stations'),
        limit('users'),
        limit('devices'),
        {
          label: 'Choose',
          action: true,
          cell: (plan) => (
            <button type="button" className="btn alt" onClick={() => onChoose(plan)}>
              {mine(plan) ? 'Change how I pay' : `Choose ${plan.name}`}
            </button>
          ),
        },
      ]}
      rows={view.plans}
      rowKey={(plan) => plan.key}
      empty="No plan can be chosen yet."
    />
  );
}

const PaystackNote = ({ method }: { method: PayMethod }) =>
  method === 'transfer' || method === 'saved' ? null : (
    <p className="muted sm">
      You pay on Paystack’s page; we never see your card number. Your card or account is saved for
      the next payments, and you can remove it here at any time.
    </p>
  );

/** What a choice costs; nothing while the answer is for another choice. */
function useQuote(choice: QuotePlanInput | { addonId: string }): {
  quote?: BillingQuote;
  error?: string;
} {
  const [answer, setAnswer] = useState<{ key: string; quote?: BillingQuote; error?: string }>();
  const key = JSON.stringify(choice);
  useEffect(() => {
    let live = true;
    const asked = JSON.parse(key) as typeof choice;
    ('addonId' in asked ? api.billing.quoteAddon(asked.addonId) : api.billing.quote(asked)).then(
      (quote) => live && setAnswer({ key, quote }),
      (error: unknown) => live && setAnswer({ key, error: errorText(error) }),
    );
    return () => {
      live = false;
    };
  }, [key]);
  return answer?.key === key ? answer : {};
}

/** BIL-02, BIL-09, BR-SUB-05: how often, with which coupon, what it costs, then pay. */
export function ChoosePlan({
  plan,
  view,
  busy,
  onPay,
  onClose,
}: {
  plan: PlanOffer;
  view: BillingOverview;
  busy: boolean;
  onPay: (choice: {
    planKey: string;
    interval: Interval;
    coupon?: string;
    method: PayMethod;
  }) => void;
  onClose: () => void;
}) {
  const [interval, setInterval] = useState<Interval>(view.interval ?? 'monthly');
  const [typed, setTyped] = useState('');
  const [coupon, setCoupon] = useState('');
  const [chosen, setMethod] = useState<PayMethod | null>(null);
  const { quote, error } = useQuote({
    planKey: plan.key,
    interval,
    ...(coupon ? { coupon } : {}),
  });
  const methods = methodsFor(view, interval);
  const method = chosen && methods.includes(chosen) ? chosen : (methods[0] ?? 'card');
  const now = quote?.when === 'now';
  return (
    <div className="choose-plan">
      <fieldset className="plain-fieldset">
        <legend>How often do you pay?</legend>
        <div className="choices">
          {INTERVALS.map((each) => (
            <label key={each.value}>
              <input
                type="radio"
                name="interval"
                checked={interval === each.value}
                onChange={() => setInterval(each.value)}
              />{' '}
              {each.label}
              {each.note ? <span className="muted"> ({each.note})</span> : null}
            </label>
          ))}
        </div>
      </fieldset>
      {view.coupon ? null : (
        <form
          className="form-row"
          onSubmit={(event) => {
            event.preventDefault();
            setCoupon(typed.trim());
          }}
        >
          <label className="form-field">
            Coupon (optional)
            <input
              className="field"
              value={typed}
              maxLength={40}
              autoComplete="off"
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <button type="submit" className="btn alt" disabled={typed.trim() === coupon}>
            {typed.trim() === '' && coupon ? 'Remove' : 'Use coupon'}
          </button>
        </form>
      )}
      {error ? (
        <ErrorNote>
          <p>{error}</p>
        </ErrorNote>
      ) : quote ? (
        <>
          <p>
            {now
              ? `For ${day(quote.periodStartsAt)} to ${day(new Date(Date.parse(quote.periodEndsAt) - 1).toISOString())}.`
              : `Nothing to pay now. This is your price from ${day(quote.periodStartsAt)}; until then your plan stays as it is.`}
          </p>
          <Amounts of={quote} />
        </>
      ) : (
        <Loading lines={4} label="Working out the price" />
      )}
      {now && !view.ready ? <NotOpen /> : null}
      <div className="form-row">
        {now && methods.length > 0 ? (
          <MethodField methods={methods} value={method} onChange={setMethod} />
        ) : null}
        <button
          type="button"
          className="btn"
          disabled={busy || !quote || (now && methods.length === 0)}
          onClick={() =>
            onPay({ planKey: plan.key, interval, method, ...(coupon ? { coupon } : {}) })
          }
        >
          {now && quote ? `Pay ${naira(quote.totalKobo)}` : 'Change at the next renewal'}
        </button>
        <button type="button" className="btn alt" onClick={onClose}>
          Not now
        </button>
      </div>
      {now ? <PaystackNote method={method} /> : null}
    </div>
  );
}

/** ADM-09: where to reach Dip Ledger; nothing while none of it is set. */
export function Support({ to: { phone, whatsapp, email } }: { to: BillingOverview['support'] }) {
  if (!phone && !whatsapp && !email) return null;
  return (
    <p className="muted">
      Questions about your plan?
      {phone ? (
        <>
          {' '}
          Call <a href={callLink(phone)}>{showPhone(phone)}</a>.
        </>
      ) : null}
      {whatsapp ? (
        <>
          {' '}
          WhatsApp <a href={whatsAppLink(whatsapp)}>{showPhone(whatsapp)}</a>.
        </>
      ) : null}
      {email ? (
        <>
          {' '}
          Write to <a href={`mailto:${email}`}>{email}</a>.
        </>
      ) : null}
    </p>
  );
}

/** BIL-07: every payment's invoice. */
export function Invoices({
  invoices,
  onOpen,
}: {
  invoices: BillingOverview['invoices'];
  onOpen: (invoice: BillingOverview['invoices'][number]) => void;
}) {
  return (
    <DataTable
      caption="Invoices"
      columns={[
        { label: 'Invoice', cell: (row) => row.number, title: true },
        { label: 'Paid', cell: (row) => day(row.paidAt) },
        { label: 'For', cell: (row) => row.label },
        { label: 'VAT', figure: true, cell: (row) => naira(row.vatKobo) },
        { label: 'Total', figure: true, cell: (row) => naira(row.totalKobo) },
        {
          label: 'Download',
          action: true,
          cell: (row) => (
            <button
              type="button"
              className="btn alt"
              aria-label={`Download invoice ${row.number}`}
              onClick={() => onOpen(row)}
            >
              PDF
            </button>
          ),
        },
      ]}
      rows={invoices}
      rowKey={(row) => row.id}
      empty="Every payment’s invoice will be here."
    />
  );
}

type Held = BillingOverview['addons'][number];
export type AddonOffer = BillingOverview['addonOffers'][number];

/** BIL-13, BIL-14: what the business has on top of its plan, and what it can add. */
export function Addons({
  view,
  onAdd,
  onStop,
}: {
  view: BillingOverview;
  onAdd: (addon: AddonOffer) => void;
  onStop: (addon: Held, stop: boolean) => void;
}) {
  const held = new Map(view.addons.map((addon) => [addon.id, addon]));
  const paysForPlan = view.status === 'active' && !!view.interval;
  return (
    <DataTable
      caption="Add-ons"
      columns={[
        {
          label: 'Add-on',
          title: true,
          cell: (row) => (
            <>
              <span className="strong">{row.name}</span>{' '}
              {held.has(row.id) ? <Chip tone="closed">Added</Chip> : null}
            </>
          ),
        },
        {
          label: 'A station a month',
          figure: true,
          cell: (row) => (
            <>
              {naira(row.pricePerStationKobo)} <span className="muted sm">plus VAT</span>
            </>
          ),
        },
        {
          label: 'Gives',
          cell: (row) => {
            const mine = held.get(row.id);
            return (
              <>
                {row.gives.map((item) => (
                  <div key={item}>{item}</div>
                ))}
                {mine?.endsAt ? <div>Stops on {day(mine.endsAt)}</div> : null}
                {mine?.change ? (
                  <div>
                    Changes on {day(mine.change.at)}:{' '}
                    {[...mine.change.losses, ...mine.change.gains].join(', ')}
                  </div>
                ) : null}
              </>
            );
          },
        },
        {
          label: 'Change',
          action: true,
          cell: (row) => {
            const mine = held.get(row.id);
            return mine ? (
              <button type="button" className="btn alt" onClick={() => onStop(mine, !mine.endsAt)}>
                {mine.endsAt ? `Keep ${row.name}` : `Stop ${row.name}`}
              </button>
            ) : paysForPlan ? (
              <button type="button" className="btn alt" onClick={() => onAdd(row)}>
                Add {row.name}
              </button>
            ) : (
              <span className="muted">Pay for a plan first</span>
            );
          },
        },
      ]}
      rows={[...view.addons, ...view.addonOffers]}
      rowKey={(row) => row.id}
      empty="Nothing can be added to your plan yet."
    />
  );
}

/** BR-SUB-05: what it costs for the rest of the period, then pay. */
export function AddAddon({
  addon,
  view,
  busy,
  onPay,
  onClose,
}: {
  addon: AddonOffer;
  view: BillingOverview;
  busy: boolean;
  onPay: (method: PayMethod) => void;
  onClose: () => void;
}) {
  const { quote, error } = useQuote({ addonId: addon.id });
  const methods = methodsFor(view, view.interval ?? 'monthly');
  const [chosen, setMethod] = useState<PayMethod | null>(null);
  const method = chosen && methods.includes(chosen) ? chosen : (methods[0] ?? 'card');
  return (
    <div className="choose-plan">
      {error ? (
        <ErrorNote>
          <p>{error}</p>
        </ErrorNote>
      ) : quote ? (
        <>
          <p>
            It works as soon as it is paid, and this price is for the time to{' '}
            {day(before(quote.periodEndsAt))}. From then on it is paid with your plan, until you
            stop it.
          </p>
          <Amounts of={quote} />
        </>
      ) : (
        <Loading lines={3} label="Working out the price" />
      )}
      {view.ready ? null : <NotOpen />}
      <div className="form-row">
        {methods.length > 0 ? (
          <MethodField methods={methods} value={method} onChange={setMethod} />
        ) : null}
        <button
          type="button"
          className="btn"
          disabled={busy || !quote || methods.length === 0}
          onClick={() => onPay(method)}
        >
          {quote ? `Pay ${naira(quote.totalKobo)}` : 'Pay'}
        </button>
        <button type="button" className="btn alt" onClick={onClose}>
          Not now
        </button>
      </div>
      <PaystackNote method={method} />
    </div>
  );
}
