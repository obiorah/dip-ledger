'use client';

import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { LEGAL_VERSIONS } from '@dip-ledger/domain';
import { api } from '../../components/api-client';
import { numbersToSend, offersAnswer } from '../../components/numbers';
import { AccountExists, SignUpCode, SignUpForm, type SignUpValues } from '../../components/sign-up';

/** ONB-01, ONB-02: a new business signs up, proves its email address and lands in the setup wizard. */
export default function SignUpPage() {
  const router = useRouter();
  const [values, setValues] = useState<SignUpValues | null>(null);
  const [signUpId, setSignUpId] = useState<string | null>(null);
  const [exists, setExists] = useState(false);
  const [trialDays, setTrialDays] = useState<number | null>(null);
  // Without an answer the page names no number, rather than one that may be wrong.
  useEffect(() => {
    api.signUpTerms().then(
      (terms) => setTrialDays(terms.trialDays),
      () => undefined,
    );
  }, []);

  const start = async (next: SignUpValues) => {
    const { stationCount, numbers, offers, accepted, ...rest } = next;
    if (!accepted) throw new Error('Accept the terms to go on.');
    const { phone, whatsapp } = numbersToSend(numbers);
    const started = await api.signUp({
      ...rest,
      phone: phone ?? '',
      whatsapp,
      marketing: offersAnswer(offers),
      // The versions this page was built with, which are the ones it links to.
      accepted: LEGAL_VERSIONS,
      stationCount: Number(stationCount),
    });
    setValues(next);
    setSignUpId(started.signUpId);
  };

  const verify = async (code: string) => {
    if (!signUpId || !values) return;
    const done = await api.verifySignUp(signUpId, code);
    if (done.existingAccount) {
      setExists(true);
      return;
    }
    await api.signInWithPassword(values.email, values.password);
    await api.setActiveBusiness(done.tenantId);
    // ONB-03: a new business starts in the setup wizard; Home keeps the checklist if they leave it.
    router.replace('/setup');
  };

  return (
    <main className="auth">
      <div className="card auth-card">
        <Image
          className="lockup"
          src="/brand/dipledger-lockup.svg"
          alt="Dip Ledger by Brunze"
          width={240}
          height={71}
          priority
          unoptimized
        />
        {exists ? (
          <AccountExists />
        ) : signUpId && values ? (
          <SignUpCode
            email={values.email}
            onVerify={verify}
            onResend={async () => void (await api.resendSignUpCode(signUpId))}
            onBack={() => setSignUpId(null)}
          />
        ) : (
          <SignUpForm initial={values} trialDays={trialDays} onSubmit={start} />
        )}
      </div>
    </main>
  );
}
