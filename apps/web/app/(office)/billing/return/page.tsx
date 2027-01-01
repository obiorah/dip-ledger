'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '../../../../components/api-client';
import { PageHead } from '../../../../components/PageHead';
import { Card, Loading } from '../../../../components/ui';

const TRIES = 6;
const WAIT_MS = 5_000;

/**
 * BIL-02: where Paystack's page sends the person back. What the address says is not believed: the API asks
 * Paystack, a few times over half a minute, as some banks take a moment.
 */
export default function BillingReturnPage() {
  const router = useRouter();
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    let live = true;
    void (async () => {
      for (let i = 0; i < TRIES && live; i++) {
        const paid = await api.billing.returned().then(
          (answer) => answer.paid,
          () => false,
        );
        if (!live) return;
        if (paid) {
          router.replace('/billing');
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
      }
      if (live) setWaiting(false);
    })();
    return () => {
      live = false;
    };
  }, [router]);
  return (
    <>
      <PageHead title="Plan and billing" />
      <Card title={waiting ? 'Checking your payment' : 'Your payment is not confirmed yet'}>
        {waiting ? (
          <Loading lines={2} label="Checking your payment" />
        ) : (
          <>
            <p>
              If you paid, it can take a few minutes. You do not have to wait here: the plan starts
              by itself and the invoice comes by email. If you did not finish, nothing was charged.
            </p>
            <Link className="btn" href="/billing">
              Back to Plan and billing
            </Link>
          </>
        )}
      </Card>
    </>
  );
}
