'use client';

// NFR-08: what people asked about their personal data, and until when it must be answered.
import type { PlatformPrivacyRequest, PlatformPrivacyRequests } from '@dip-ledger/contracts';
import {
  PRIVACY_REQUEST_DAYS,
  PRIVACY_REQUEST_KINDS,
  type PrivacyRequestKind,
} from '@dip-ledger/domain';
import { api } from '../lib/api';
import { dayText } from '../lib/text';
import { ActionForm, Card, Chip, Field, Problem, Table, useLoad, type Column } from './ui';

export function PrivacyRequests() {
  const { data, error, reload } = useLoad(api.privacyRequests);
  return (
    <>
      <h1>Personal data</h1>
      <p className="muted">
        What people asked Dip Ledger about their personal data. Each must be answered within{' '}
        {PRIVACY_REQUEST_DAYS} days.
      </p>
      {error ? <Problem>{error}</Problem> : null}
      {data ? (
        <PrivacyRequestsView data={data} onChange={reload} />
      ) : error ? null : (
        <p className="muted">Loading</p>
      )}
    </>
  );
}

const leftText = (days: number) => {
  const many = `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'}`;
  return days < 0 ? `${many} late` : days === 0 ? 'Today' : `${many} left`;
};

const ASKED: Column<PlatformPrivacyRequest>[] = [
  {
    label: 'Who',
    cell: (row) => (
      <>
        {row.personName}
        <div className="muted">{row.contact}</div>
        {row.business ? <div className="muted">{row.business}</div> : null}
      </>
    ),
  },
  {
    label: 'What',
    cell: (row) => (
      <span className="whole">
        {PRIVACY_REQUEST_KINDS[row.kind]}
        {row.details ? <div className="muted">{row.details}</div> : null}
      </span>
    ),
  },
  { label: 'Came in', cell: (row) => dayText(row.receivedOn) },
];

export function PrivacyRequestsView({
  data: { open, answered },
  onChange,
}: {
  data: PlatformPrivacyRequests;
  onChange: () => void;
}) {
  return (
    <>
      <Card title="To answer">
        <Table
          caption="Requests to answer"
          empty="Nothing to answer."
          rows={open}
          rowKey={(row) => row.id}
          columns={[
            ...ASKED,
            {
              label: 'Answer by',
              cell: (row) => (
                <>
                  {dayText(row.dueOn)}{' '}
                  <Chip
                    name={leftText(row.daysLeft!)}
                    look={row.daysLeft! < 0 ? 'back' : row.daysLeft! <= 7 ? 'wait' : 'open'}
                  />
                </>
              ),
            },
            {
              label: 'Answered',
              cell: (row) => (
                <ActionForm
                  button="Answered"
                  look="alt"
                  send={(fields) => api.answerPrivacyRequest(row.id, { answer: fields.answer! })}
                  onDone={onChange}
                >
                  <Field label="What we did and answered">
                    <textarea
                      className="field"
                      name="answer"
                      rows={2}
                      required
                      minLength={3}
                      maxLength={2000}
                    />
                  </Field>
                </ActionForm>
              ),
            },
          ]}
        />
      </Card>
      <NewRequest onChange={onChange} />
      <Card title="Answered">
        <Table
          caption="Answered requests"
          empty="None yet."
          rows={answered}
          rowKey={(row) => row.id}
          columns={[
            ...ASKED,
            {
              label: 'Answered',
              cell: (row) => (
                <span className="whole">
                  {dayText(row.answeredAt)} by {row.answeredBy}
                  <div className="muted">{row.answer}</div>
                </span>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}

function NewRequest({ onChange }: { onChange: () => void }) {
  return (
    <Card title="Write down a request">
      <ActionForm
        button="Add"
        done="Added."
        send={(fields) =>
          api.addPrivacyRequest({
            kind: fields.kind as PrivacyRequestKind,
            personName: fields.personName!,
            contact: fields.contact!,
            business: fields.business || null,
            details: fields.details || null,
            receivedOn: fields.receivedOn!,
          })
        }
        onDone={onChange}
      >
        <div className="fields">
          <Field label="Name">
            <input className="field" name="personName" required minLength={2} maxLength={120} />
          </Field>
          <Field label="Email or phone number">
            <input className="field" name="contact" required minLength={5} maxLength={254} />
          </Field>
          <Field label="Business, if they work for one">
            <input className="field" name="business" maxLength={160} />
          </Field>
          <Field label="What they ask">
            <select className="field" name="kind" required defaultValue="">
              <option value="" disabled>
                Choose
              </option>
              {Object.entries(PRIVACY_REQUEST_KINDS).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Day it came in">
            <input className="field" name="receivedOn" type="date" required />
          </Field>
        </div>
        <Field label="In their words" hint="Only what is needed to answer. No ID numbers.">
          <textarea className="field" name="details" rows={3} maxLength={2000} />
        </Field>
      </ActionForm>
    </Card>
  );
}
