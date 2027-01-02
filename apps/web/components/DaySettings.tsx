'use client';

import { useState, type FormEvent } from 'react';
import type { UpdateSettingsInput } from '@dip-ledger/contracts';
import type { CompanyDetails } from '../lib/setup';
import { formatDay } from '../lib/time';
import { api } from './api-client';
import { Card, LoadError, Loading } from './ui';
import { Outcome, useData } from './useData';

/** PLT-14, PLT-07: the trading day, receipts and the station phones. */
export function DaySettings() {
  const { data, act, message, loadFailed, reload } = useData(api.companyDetails);
  return (
    <Card
      className="settings-card"
      id="day-and-receipts"
      title="Trading day, receipts and phones"
      sub="For all stations of the business."
    >
      {loadFailed ? null : <Outcome message={message} />}
      {data ? (
        <DaySettingsForm
          key={`${data.tradingDayStart} ${data.nextDayStart?.start ?? ''}`}
          details={data}
          onSubmit={(input) => void act(() => api.updateSettings(input), 'Saved.')}
        />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>{message?.text ?? 'These settings did not load.'}</LoadError>
      ) : (
        <Loading lines={4} label="Loading the settings" />
      )}
    </Card>
  );
}

export function DaySettingsForm({
  details,
  onSubmit,
}: {
  details: CompanyDetails;
  onSubmit: (input: UpdateSettingsInput) => void;
}) {
  const saved = details.nextDayStart?.start ?? details.tradingDayStart;
  const [start, setStart] = useState(saved);
  const [currency, setCurrency] = useState(details.currencyDisplay);
  const [footer, setFooter] = useState(details.receiptFooter ?? '');
  const [idle, setIdle] = useState(String(details.deviceIdleMinutes));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit({
      // Only what was changed, so that the audit log names nothing else.
      ...(start === saved ? {} : { tradingDayStart: start }),
      ...(currency === details.currencyDisplay ? {} : { currencyDisplay: currency }),
      ...((footer.trim() || null) === details.receiptFooter
        ? {}
        : { receiptFooter: footer.trim() || null }),
      ...(Number(idle) === details.deviceIdleMinutes ? {} : { deviceIdleMinutes: Number(idle) }),
    });
  };
  return (
    <form onSubmit={submit} className="setup-form">
      <label className="form-field">
        The trading day starts at (Lagos time)
        <input
          className="field"
          type="time"
          required
          value={start}
          onChange={(event) => setStart(event.target.value)}
          aria-describedby="day-start-note"
        />
      </label>
      <p className="sm muted" id="day-start-note">
        A new time counts from the next trading day. Today keeps its start, and no old record moves
        to another day.
        {details.nextDayStart
          ? ` Now ${details.tradingDayStart}; ${details.nextDayStart.start} from ${formatDay(details.nextDayStart.from)}.`
          : ''}
      </p>
      <label className="form-field">
        How money is written on receipts and purchase orders
        <select
          className="field"
          value={currency}
          onChange={(event) => setCurrency(event.target.value as typeof currency)}
        >
          <option value="symbol">₦1,250.00</option>
          <option value="code">NGN 1,250.00</option>
        </select>
      </label>
      <label className="form-field">
        Words at the foot of every receipt (optional)
        <textarea
          className="field"
          rows={2}
          maxLength={500}
          value={footer}
          onChange={(event) => setFooter(event.target.value)}
        />
      </label>
      <label className="form-field">
        A station phone locks after this many minutes without use (1 to 240)
        <input
          className="field num"
          type="number"
          required
          min={1}
          max={240}
          step={1}
          value={idle}
          onChange={(event) => setIdle(event.target.value)}
        />
      </label>
      <div className="form-row">
        <button type="submit" className="btn">
          Save
        </button>
      </div>
    </form>
  );
}
