'use client';

import '../../wet-stock.css';
import '../../billing.css';
import { useState } from 'react';
import type { BillingOverview, PayOutcome, PlanOffer } from '@dip-ledger/contracts';
import { api } from '../../../components/api-client';
import {
  ChoosePlan,
  ComparePlans,
  Included,
  Invoices,
  OpenBill,
  PlanNow,
  Support,
} from '../../../components/billing';
import { useConfirm } from '../../../components/Confirm';
import { PageHead } from '../../../components/PageHead';
import { Card, LoadError, Loading } from '../../../components/ui';
import { Outcome, saveFile, useData } from '../../../components/useData';
import { formatLagosDay } from '../../../lib/time';

/** What a payment that went on to no other page says. */
function doneText(outcome: PayOutcome): string {
  if (outcome.next === 'paid') return 'Paid. Thank you; your invoice is below and in your email.';
  if (outcome.next === 'at_renewal')
    return `Saved. It changes on ${formatLagosDay(new Date(outcome.at))}.`;
  if (outcome.next === 'transfer') return 'Saved. The bank details are under To pay.';
  return 'The payment is being processed. We check it every minute.';
}

/** BIL-14: the business's plan, what is owed, what it includes, the other plans, and every invoice. */
export default function BillingPage() {
  const { data, act, fail, message, loadFailed, reload } = useData<BillingOverview>(
    api.billing.overview,
  );
  const [choosing, setChoosing] = useState<PlanOffer | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, dialog] = useConfirm();

  const pay = async (start: () => Promise<PayOutcome>) => {
    setBusy(true);
    try {
      const outcome = await start();
      if (outcome.next === 'redirect') {
        window.location.assign(outcome.url);
        return;
      }
      if (outcome.next === 'failed') {
        fail(new Error(`The payment did not go through: ${outcome.reason}`));
        return;
      }
      await act(() => Promise.resolve(), doneText(outcome));
      setChoosing(null);
      window.scrollTo({ top: 0 });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (view: BillingOverview) => {
    const until = view.periodEndsAt ? formatLagosDay(new Date(view.periodEndsAt)) : 'its end';
    if (
      await ask({
        text: `Stop your plan? It runs until ${until}, then the business becomes read-only.`,
        yes: 'Stop the plan',
        no: 'Keep it',
      })
    )
      await act(() => api.billing.setCancelled(true), `Your plan ends on ${until}.`);
  };
  const forget = async () => {
    if (
      await ask({
        text: 'Remove the saved card or account? Your next renewal will not be paid by itself.',
        yes: 'Remove',
      })
    )
      await act(() => api.billing.removeAuthorization(), 'Removed.');
  };

  if (!data)
    return (
      <>
        <PageHead title="Plan and billing" />
        <Card>
          {loadFailed ? (
            <LoadError onRetry={reload}>{message?.text ?? 'Your plan did not load.'}</LoadError>
          ) : (
            <Loading lines={8} label="Loading your plan" />
          )}
        </Card>
      </>
    );
  return (
    <>
      <PageHead title="Plan and billing" />
      <Outcome message={message} />
      {dialog}
      <div className="cards">
        <Card
          title="Your plan"
          actions={
            <>
              {data.paymentMethod ? (
                <button type="button" className="btn alt" onClick={() => void forget()}>
                  Remove the saved {data.paymentMethod.channel === 'card' ? 'card' : 'account'}
                </button>
              ) : null}
              {data.interval && data.status === 'active' ? (
                data.cancelAtPeriodEnd ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      void act(() => api.billing.setCancelled(false), 'Your plan goes on.')
                    }
                  >
                    Keep my plan
                  </button>
                ) : (
                  <button type="button" className="btn alt" onClick={() => void cancel(data)}>
                    Stop the plan
                  </button>
                )
              ) : null}
            </>
          }
        >
          <PlanNow view={data} />
        </Card>
        {data.toPay.length > 0 && !choosing && !data.suspended ? (
          <Card title="To pay">
            {data.toPay.map((bill) => (
              <OpenBill
                key={bill.id}
                bill={bill}
                view={data}
                busy={busy}
                onPay={(method) => void pay(() => api.billing.pay(method))}
              />
            ))}
          </Card>
        ) : null}
        {choosing ? (
          <Card title={`${choosing.name}: how do you want to pay?`} focus key={choosing.key}>
            <ChoosePlan
              plan={choosing}
              view={data}
              busy={busy}
              onPay={(choice) => void pay(() => api.billing.choose(choice))}
              onClose={() => setChoosing(null)}
            />
          </Card>
        ) : null}
        {data.suspended ? null : (
          <Card
            title="Plans"
            sub="Prices are for one station for one month, plus VAT. 10% off from 10 stations, 15% from 20."
          >
            <ComparePlans view={data} onChoose={setChoosing} />
          </Card>
        )}
        <Card title="What you can use now">
          <Included view={data} />
        </Card>
        <Card title="Invoices">
          <Invoices
            invoices={data.invoices}
            onOpen={(invoice) =>
              void api.billing
                .invoicePdf(invoice.id)
                .then((file) => saveFile(`Dip-Ledger-invoice-${invoice.number}.pdf`, file), fail)
            }
          />
        </Card>
      </div>
      <Support to={data.support} />
    </>
  );
}
