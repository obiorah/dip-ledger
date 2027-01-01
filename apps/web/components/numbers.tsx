'use client';

// ONB-01, ONB-03, NFR-08: a person's numbers for calls and WhatsApp, and the box about offers.
import Link from 'next/link';
import { useId, useState, type FormEvent } from 'react';
import type { ContactNumbersInput, OwnNumbers, OwnNumbersInput } from '@dip-ledger/contracts';
import { CONTACT_ROLES, MARKETING_WORDING, NUMBERS_PURPOSE, showPhone } from '@dip-ledger/domain';
import { activeSample } from '../lib/session';
import { api } from './api-client';
import { useOffice } from './BackOffice';
import { Card, LoadError, Loading } from './ui';
import { Outcome, useData, type Act } from './useData';

/** The two numbers as they stand in a form: one box says that WhatsApp is the same. */
export interface TypedNumbers {
  phone: string;
  whatsapp: string;
  same: boolean;
}
export const NO_NUMBERS: TypedNumbers = { phone: '', whatsapp: '', same: true };

export const typedFrom = ({ phone, whatsapp }: ContactNumbersInput): TypedNumbers => ({
  phone: phone ? showPhone(phone) : '',
  whatsapp: whatsapp ? showPhone(whatsapp) : '',
  same: !phone && !whatsapp ? true : phone === whatsapp,
});
export const numbersToSend = ({ phone, whatsapp, same }: TypedNumbers) => {
  const call = phone.trim() || null;
  return { phone: call, whatsapp: same ? call : whatsapp.trim() || null };
};

export function NumberFields({
  value,
  onChange,
  needed,
  of = 'mine',
}: {
  value: TypedNumbers;
  onChange: (next: TypedNumbers) => void;
  needed: boolean;
  /** Whose numbers they are, for the words of the box. */
  of?: 'mine' | 'theirs';
}) {
  return (
    <>
      <label className="form-field">
        Phone number for calls{needed ? '' : ' (optional)'}
        <input
          className="field"
          type="tel"
          autoComplete={of === 'mine' ? 'tel' : 'off'}
          placeholder="0803 123 4567"
          maxLength={40}
          required={needed}
          value={value.phone}
          onChange={(event) => onChange({ ...value, phone: event.target.value })}
        />
      </label>
      <label className="tick">
        <input
          type="checkbox"
          checked={value.same}
          onChange={(event) => onChange({ ...value, same: event.target.checked })}
        />
        <span>{of === 'mine' ? 'My' : 'Their'} WhatsApp number is the same</span>
      </label>
      {value.same ? null : (
        <label className="form-field">
          WhatsApp number (optional)
          <input
            className="field"
            type="tel"
            autoComplete="off"
            placeholder="0803 123 4567"
            maxLength={40}
            value={value.whatsapp}
            onChange={(event) => onChange({ ...value, whatsapp: event.target.value })}
          />
        </label>
      )}
      <p className="muted sm">
        {of === 'mine'
          ? NUMBERS_PURPOSE
          : `Tell them: “${NUMBERS_PURPOSE}” They can change them under Settings.`}
      </p>
    </>
  );
}

/** NFR-08: never ticked beforehand, and never needed. */
export function OffersTick({
  agreed,
  onChange,
}: {
  agreed: boolean;
  onChange: (agreed: boolean) => void;
}) {
  return (
    <label className="tick">
      <input
        type="checkbox"
        checked={agreed}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{MARKETING_WORDING}</span>
    </label>
  );
}

export const offersAnswer = (agreed: boolean) => ({ agreed, wording: MARKETING_WORDING });

/** The person's own card under Settings. */
export function MyNumbers() {
  const { me } = useOffice();
  const { data, act, message, loadFailed, reload } = useData(api.ownNumbers);
  const needed = me.roles.some(({ role }) => (CONTACT_ROLES as readonly string[]).includes(role));
  return (
    <Card
      className="settings-card"
      id="my-numbers"
      title="My phone numbers"
      sub="For calls and WhatsApp from Dip Ledger’s team."
    >
      {loadFailed ? null : <Outcome message={message} />}
      {data ? (
        <MyNumbersForm numbers={data} needed={needed} act={act} />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>Your numbers did not load.</LoadError>
      ) : (
        <Loading lines={3} label="Loading your numbers" />
      )}
    </Card>
  );
}

export function MyNumbersForm({
  numbers,
  needed,
  act,
}: {
  numbers: OwnNumbers;
  needed: boolean;
  act: Act;
}) {
  const [typed, setTyped] = useState(() => typedFrom(numbers));
  const [agreed, setAgreed] = useState(numbers.marketing?.agreed ?? false);
  const save = (event: FormEvent) => {
    event.preventDefault();
    const input: OwnNumbersInput = { ...numbersToSend(typed), marketing: offersAnswer(agreed) };
    void act(() => api.saveOwnNumbers(input), 'Your numbers are saved.');
  };
  return (
    <form className="setup-form" onSubmit={save}>
      <NumberFields value={typed} onChange={setTyped} needed={needed} />
      <OffersTick agreed={agreed} onChange={setAgreed} />
      <button type="submit" className="btn">
        Save
      </button>
    </form>
  );
}

/** ONB-03: an owner corrects one of their managers' numbers, in the Staff page's panel. */
export function ManagerNumbers({
  name,
  numbers,
  onSave,
}: {
  name: string;
  numbers: ContactNumbersInput;
  onSave: (numbers: ContactNumbersInput) => void;
}) {
  const [typed, setTyped] = useState(() => typedFrom(numbers));
  const heading = useId();
  return (
    <form
      className="setup-form"
      aria-labelledby={heading}
      onSubmit={(event) => {
        event.preventDefault();
        onSave(numbersToSend(typed));
      }}
    >
      <h3 id={heading}>Phone numbers of {name}</h3>
      <NumberFields value={typed} onChange={setTyped} needed of="theirs" />
      <button type="submit" className="btn">
        Save numbers
      </button>
    </form>
  );
}

const ASKS: Record<NonNullable<OwnNumbers['ask']>, string> = {
  phone: 'Add your phone number, so that Dip Ledger can call you when you need help.',
  whatsapp: 'Add your WhatsApp number, so that Dip Ledger can help you there too.',
  offers: 'Check your phone numbers, and say whether we may contact you about offers.',
};

export function NumbersAskLine({
  ask,
  onPutAway,
}: {
  ask: OwnNumbers['ask'];
  onPutAway: () => void;
}) {
  if (!ask) return null;
  return (
    <p className="ask-line">
      <span>
        {ASKS[ask]} <Link href="/settings#my-numbers">Open Settings</Link>
      </span>
      <button type="button" className="btn alt" onClick={onPutAway}>
        Put away
      </button>
    </p>
  );
}

/** ONB-03: one line on Home for an owner or a manager with a number missing. It says nothing when it cannot load. */
export function NumbersAsk() {
  const { me } = useOffice();
  const asked =
    !me.support &&
    !activeSample(me) &&
    me.roles.some(({ role }) => (CONTACT_ROLES as readonly string[]).includes(role));
  return asked ? <LoadedAsk /> : null;
}

function LoadedAsk() {
  const { data, act } = useData(api.ownNumbers);
  return (
    <NumbersAskLine
      ask={data?.ask ?? null}
      onPutAway={() => void act(api.putNumbersAway, 'Put away. You find it under Settings.')}
    />
  );
}
