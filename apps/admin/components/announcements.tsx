'use client';

// ADM-08: what the businesses read in the back office.
import type { PlatformAnnouncement, PlatformAnnouncements } from '@dip-ledger/contracts';
import { api } from '../lib/api';
import { dayText, lastDayText } from '../lib/text';
import { ActionForm, Card, Chip, Field, Problem, Table, useLoad } from './ui';

export function Announcements() {
  const { data, error, reload } = useLoad(api.announcements);
  return (
    <>
      <h1>Announcements</h1>
      {error ? <Problem>{error}</Problem> : null}
      {data ? (
        <AnnouncementsView data={data} onChange={reload} />
      ) : error ? null : (
        <p className="muted">Loading</p>
      )}
    </>
  );
}

const KIND = { banner: 'Banner', release_note: 'Release note' };
const STATE: Record<PlatformAnnouncement['state'], { name: string; look: string }> = {
  waiting: { name: 'Not yet', look: 'wait' },
  shown: { name: 'Shown now', look: 'closed' },
  ended: { name: 'Ended', look: '' },
  stopped: { name: 'Stopped', look: '' },
};

export function AnnouncementsView({
  data: { announcements, plans },
  onChange,
}: {
  data: PlatformAnnouncements;
  onChange: () => void;
}) {
  return (
    <>
      <Card title="New announcement">
        <ActionForm
          button="Publish"
          done="Published."
          send={(fields) =>
            api.publishAnnouncement({
              kind: fields.kind as 'banner' | 'release_note',
              title: fields.title!,
              body: fields.body!,
              planId: fields.planId || null,
              firstDay: fields.firstDay!,
              lastDay: fields.lastDay!,
            })
          }
          onDone={onChange}
        >
          <div className="fields">
            <Field
              label="Kind"
              hint="A banner stays until its last day. A release note can be put away."
            >
              <select className="field" name="kind" defaultValue="banner">
                <option value="banner">Banner</option>
                <option value="release_note">Release note</option>
              </select>
            </Field>
            <Field label="Who sees it">
              <select className="field" name="planId" defaultValue="">
                <option value="">Every business</option>
                {plans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    Businesses on {plan.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="First day">
              <input className="field" name="firstDay" type="date" required />
            </Field>
            <Field label="Last day">
              <input className="field" name="lastDay" type="date" required />
            </Field>
          </div>
          <Field label="Title">
            <input className="field" name="title" required minLength={3} maxLength={120} />
          </Field>
          <Field
            label="What it says"
            hint="Plain text. It can’t be changed after publishing: stop it and write it again."
          >
            <textarea
              className="field"
              name="body"
              rows={4}
              required
              minLength={3}
              maxLength={2000}
            />
          </Field>
        </ActionForm>
      </Card>
      <Card title="Announcements so far">
        <Table
          caption="Announcements"
          empty="No announcement yet."
          rows={announcements}
          rowKey={(row) => row.id}
          columns={[
            {
              label: 'What',
              cell: (row) => (
                <>
                  {row.title}
                  <br />
                  <small className="muted">{row.body}</small>
                </>
              ),
            },
            { label: 'Kind', cell: (row) => KIND[row.kind] },
            { label: 'Who', cell: (row) => row.plan ?? 'Every business' },
            {
              label: 'Days',
              cell: (row) => `${dayText(row.startsAt)} to ${lastDayText(row.endsAt)}`,
            },
            {
              label: 'Now',
              cell: (row) => <Chip name={STATE[row.state].name} look={STATE[row.state].look} />,
            },
            {
              label: 'Stop',
              cell: (row) =>
                row.state === 'shown' || row.state === 'waiting' ? (
                  <ActionForm
                    button="Stop it"
                    look="alt"
                    send={() => api.stopAnnouncement(row.id)}
                    onDone={onChange}
                  />
                ) : (
                  '–'
                ),
            },
          ]}
        />
      </Card>
    </>
  );
}
