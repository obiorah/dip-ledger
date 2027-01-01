'use client';

// NOT-04: when the daily summary goes out, on the Settings page, for owners.
import { useState, type FormEvent } from 'react';
import type { SummaryTime } from '@dip-ledger/contracts';
import { summaryRunOn } from '@dip-ledger/domain';
import { formatClock, formatDay, formatLagos } from '../lib/time';
import { api } from './api-client';
import { Card, LoadError, Loading } from './ui';
import { Outcome, useData } from './useData';

/** Which day a time covers, in words: "At 10:00 pm you get the trading day that is running, so far." */
export function coversText(time: string, dayStart: string): string {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return 'Choose a time.';
  const { at, whole } = summaryRunOn('2027-01-01', time, dayStart);
  return whole
    ? `At ${formatClock(at)} you get the trading day that has just ended, the whole day.`
    : `At ${formatClock(at)} you get the trading day that is running, so far.`;
}

/** "Next: 1 Jan 2027, 10:00 pm, for Friday 1 January 2027 so far." */
export function nextText({ next }: SummaryTime): string {
  return `Next: ${formatLagos(next.at)}, for ${formatDay(next.tradingDay)}${next.whole ? ', the whole day' : ' so far'}.`;
}

export function DailySummaryCard() {
  const { data, act, message, loadFailed, reload } = useData(api.summaryTime);
  return (
    <Card
      className="settings-card"
      id="daily-summary"
      title="Daily summary"
      sub="Each station’s litres, sales, cash difference, stock, expenses and alerts, sent to the owners once a day."
    >
      {loadFailed ? null : <Outcome message={message} />}
      {data ? (
        <SummaryTimeForm
          key={data.time}
          summary={data}
          onSave={(time) =>
            void act(() => api.setSummaryTime(time), 'Saved. The next summary is shown below.')
          }
        />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>The time of the daily summary did not load.</LoadError>
      ) : (
        <Loading lines={2} label="Loading the time of the daily summary" />
      )}
    </Card>
  );
}

export function SummaryTimeForm({
  summary,
  onSave,
}: {
  summary: SummaryTime;
  onSave: (time: string) => void;
}) {
  const [time, setTime] = useState(summary.time);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave(time);
  };
  return (
    <form onSubmit={submit} className="summary-time">
      <label className="form-field">
        <span>Send it at (Lagos time)</span>
        <input
          className="field"
          type="time"
          required
          value={time}
          onChange={(event) => setTime(event.target.value)}
        />
      </label>
      <button type="submit" className="btn" disabled={time === summary.time || !time}>
        Save time
      </button>
      <p>{coversText(time, summary.tradingDayStart)}</p>
      <p className="muted">{nextText(summary)}</p>
      <p className="sm muted">
        One time for the business. Each owner chooses email, push or neither under How to tell me.
      </p>
    </form>
  );
}
