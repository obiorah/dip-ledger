'use client';

// RPT-09 (P1.7): the parts of the Bank page about cash: each day's cash to lodge, the lodgements, the form and the
// business's bank accounts.
import { useState, type FormEvent, type ReactNode } from 'react';
import type {
  BankAccount,
  BankAccountInput,
  DocumentItem,
  Lodgement,
  LodgementDay,
  LodgementInput,
  LodgementStart,
} from '@dip-ledger/contracts';
import { formatNaira } from '@dip-ledger/domain';
import { daysToLodge, lodgementInputOf, stillToLodge, type LodgementForm } from '../lib/banking';
import { naira } from '../lib/expenses';
import { formatDay, formatLagos } from '../lib/time';
import { api } from './api-client';
import { PhotoGallery } from './shift-photos';
import { errorText } from './useData';
import { Card, Chip, DataTable, Difference, ErrorNote, Loading, type Column } from './ui';
import { useReadColumns, Writes } from './plan-access';

export const accountName = (account: BankAccount) =>
  `${account.bankName}, ${account.name}${account.lastDigits ? ` (${account.lastDigits})` : ''}`;

/** What came before the period, shown as a station's first line. */
type Line = LodgementDay | { stationId: string; broughtForwardKobo: string };

/**
 * RPT-09: per station and day: to lodge, lodged, the difference and the running total, after what was brought forward.
 * Empty days are left out.
 */
export function LodgementDaysTable({
  days,
  starts,
  stations,
}: {
  days: readonly LodgementDay[];
  starts: readonly LodgementStart[];
  stations: ReadonlyMap<string, string>;
}) {
  const only = (cell: (row: LodgementDay) => ReactNode) => (row: Line) =>
    'tradingDay' in row ? cell(row) : '';
  const shown = days.filter((day) => day.toLodgeKobo !== null || day.lodgedKobo !== '0');
  const rows = [...new Set(days.map((day) => day.stationId))].flatMap((stationId): Line[] => {
    const before = starts.find((each) => each.stationId === stationId)?.broughtForwardKobo;
    return [
      ...(before ? [{ stationId, broughtForwardKobo: before }] : []),
      ...shown.filter((day) => day.stationId === stationId),
    ];
  });
  const columns: Column<Line>[] = [
    {
      label: 'Day',
      title: true,
      cell: (row) =>
        'broughtForwardKobo' in row ? (
          <strong>Brought forward</strong>
        ) : (
          <>
            <strong>{formatDay(row.tradingDay)}</strong>{' '}
            {row.final ? null : <Chip tone="wait">Not final</Chip>}
          </>
        ),
    },
    ...(new Set(days.map((day) => day.stationId)).size > 1
      ? [{ label: 'Station', cell: (row: Line) => stations.get(row.stationId) ?? '' }]
      : []),
    {
      label: 'To lodge',
      figure: true,
      cell: only((row) => (row.toLodgeKobo === null ? 'Nothing counted' : naira(row.toLodgeKobo))),
    },
    {
      label: 'Lodged',
      figure: true,
      cell: only((row) => (row.lodgedKobo === '0' ? 'Nothing lodged' : naira(row.lodgedKobo))),
    },
    {
      label: 'Difference',
      figure: true,
      cell: only((row) => <Difference varianceKobo={row.differenceKobo} />),
    },
    {
      label: 'Running total',
      figure: true,
      cell: (row) => {
        const kobo = 'broughtForwardKobo' in row ? row.broughtForwardKobo : row.runningKobo;
        return kobo === null ? 'Before the start' : <Difference varianceKobo={kobo} />;
      },
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={(row) => `${row.stationId} ${'tradingDay' in row ? row.tradingDay : 'before'}`}
      empty="No cash was counted or lodged in this period."
    />
  );
}

/** RPT-09: where each station's running total starts. Only the owner moves it. */
export function LodgementStarts({
  starts,
  stations,
  today,
  onSet,
}: {
  starts: readonly LodgementStart[];
  stations: ReadonlyMap<string, string>;
  today: string;
  onSet?: (stationId: string, startDay: string | null) => void;
}) {
  return (
    <details className="running-starts">
      <summary>Where the running total starts</summary>
      <p className="muted">
        At the first day any lodgement is for, so cash from before you recorded lodgements is not in
        it. The owner can choose a later day.
      </p>
      <ul>
        {starts.map((start) => (
          <li key={start.stationId}>
            <span>
              <strong>{stations.get(start.stationId)}</strong>:{' '}
              {start.startDay
                ? formatDay(start.startDay)
                : 'no lodgement yet, so there is no running total'}
              {start.setDay ? ' (chosen)' : ''}
            </span>
            {onSet ? (
              <form
                key={start.setDay}
                className="no-print"
                onSubmit={(event) => {
                  event.preventDefault();
                  const day = new FormData(event.currentTarget).get('day');
                  onSet(start.stationId, day ? String(day) : null);
                }}
              >
                <input
                  className="field"
                  type="date"
                  name="day"
                  max={today}
                  defaultValue={start.setDay ?? ''}
                  aria-label={`Start day of ${stations.get(start.stationId) ?? 'the station'}`}
                />
                <button type="submit" className="btn alt">
                  Save
                </button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** RPT-09: the lodgements of the period, newest first; a reversed one stays and counts nowhere. */
export function LodgementTable({
  lodgements,
  onReverse,
  onSlip,
}: {
  lodgements: readonly Lodgement[];
  /** Left out for who only looks. */
  onReverse?: (lodgement: Lodgement) => void;
  onSlip?: (lodgement: Lodgement, file: File) => void;
}) {
  const columns: Column<Lodgement>[] = [
    {
      label: 'Lodgement',
      title: true,
      cell: (row) => (
        <>
          <strong>{naira(row.amountKobo)}</strong> on {formatDay(row.lodgedOn)}{' '}
          {row.reversal ? <Chip tone="stale">Reversed</Chip> : null}
          {row.note ? <span className="muted sm block">{row.note}</span> : null}
          {row.reversal ? (
            <span className="muted sm block">
              {row.reversal.reason} ({row.reversal.by ?? 'someone'}, {formatLagos(row.reversal.at)})
            </span>
          ) : null}
        </>
      ),
    },
    { label: 'Station', cell: (row) => row.stationName },
    { label: 'Account', cell: (row) => row.accountText },
    { label: 'Reference', cell: (row) => row.reference },
    {
      label: 'For the days',
      cell: (row) =>
        row.days.map((day) => (
          <span key={day.tradingDay} className="block">
            {formatDay(day.tradingDay)}: {naira(day.amountKobo)}
          </span>
        )),
    },
    {
      label: 'Recorded by',
      cell: (row) => (
        <>
          {row.recordedBy ?? 'Someone who left'}
          <span className="muted sm block">{formatLagos(row.recordedAt)}</span>
        </>
      ),
    },
    {
      label: 'Slip',
      cell: (row) => {
        if (row.hasSlip) return <SlipButton lodgement={row} />;
        if (!onSlip || row.reversal) return 'None kept';
        return (
          <label className="btn alt no-print">
            Add photo
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) onSlip(row, file);
              }}
            />
          </label>
        );
      },
    },
    ...(onReverse
      ? [
          {
            label: 'Actions',
            action: true,
            cell: (row: Lodgement) =>
              row.reversal ? null : (
                <button type="button" className="btn alt" onClick={() => onReverse(row)}>
                  Reverse
                </button>
              ),
          },
        ]
      : []),
  ];
  return (
    <DataTable
      columns={columns}
      rows={lodgements}
      rowKey={(row) => row.id}
      empty="Cash taken to the bank in this period appears here."
    />
  );
}

/** NFR-22: the slip's photo, loaded only when asked for. */
function SlipButton({ lodgement }: { lodgement: Lodgement }) {
  const [photos, setPhotos] = useState<DocumentItem[] | 'loading' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = async () => {
    setProblem(null);
    setPhotos('loading');
    try {
      setPhotos((await api.documents('lodgement_slip', lodgement.id)).documents);
    } catch (error) {
      setPhotos(null);
      setProblem(errorText(error));
    }
  };
  if (photos === 'loading') return <Loading lines={1} label="Loading the slip" />;
  if (photos)
    return (
      <PhotoGallery
        photos={photos.map((item) => ({ item, caption: `Slip ${lodgement.reference}` }))}
      />
    );
  return (
    <>
      {problem ? (
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      ) : null}
      <button type="button" className="btn alt no-print" onClick={load}>
        See slip
      </button>
    </>
  );
}

/** RPT-09: cash paid in. The days come from the period shown: those with cash still to lodge, or every day. */
export function RecordLodgementForm({
  stations,
  accounts,
  days,
  today,
  onRecord,
}: {
  stations: readonly { id: string; name: string }[];
  accounts: readonly BankAccount[];
  days: readonly LodgementDay[];
  /** Today in Lagos: the latest day on a slip. */
  today: string;
  onRecord: (input: LodgementInput, slip: File | null) => Promise<boolean>;
}) {
  const inUse = accounts.filter((account) => !account.archived);
  const blank = (): LodgementForm => ({
    bankAccountId: inUse.length === 1 ? inUse[0]!.id : '',
    amount: '',
    reference: '',
    lodgedOn: today,
    note: '',
    days: [],
  });
  const [stationId, setStationId] = useState(stations.length === 1 ? stations[0]!.id : '');
  const [form, setForm] = useState<LodgementForm>(blank);
  const [everyDay, setEveryDay] = useState(false);
  const [slip, setSlip] = useState<File | null>(null);
  // A new id is a new lodgement; the same one again is a retry. It also empties the file input.
  const [id, setId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (more: Partial<LodgementForm>) => setForm((was) => ({ ...was, ...more }));
  const offered = everyDay
    ? days.filter((day) => day.stationId === stationId)
    : daysToLodge(days, stationId);
  const mine = days.filter((day) => day.stationId === stationId);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    let input: LodgementInput;
    try {
      input = lodgementInputOf(id, stationId, form);
    } catch (error) {
      setProblem(errorText(error));
      return;
    }
    setBusy(true);
    const done = await onRecord(input, slip);
    setBusy(false);
    if (!done) return;
    setForm(blank());
    setSlip(null);
    setId(crypto.randomUUID());
  };
  if (inUse.length === 0)
    return (
      <Card title="Record a lodgement">
        <p>Add a bank account first, under Accounts.</p>
      </Card>
    );
  return (
    <Card
      title="Record a lodgement"
      sub="Cash paid into the bank. It fills the oldest ticked day first; anything over goes to the last one."
    >
      {problem ? (
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      ) : null}
      <form className="limits" onSubmit={(event) => void submit(event)}>
        {stations.length > 1 ? (
          <label>
            Station
            <select
              className="field"
              required
              value={stationId}
              onChange={(event) => {
                setStationId(event.target.value);
                set({ days: [] });
              }}
            >
              <option value="">Choose the station</option>
              {stations.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {stationId ? (
          <fieldset className="choices count-scope lodge-days">
            <legend>Trading days the cash is from</legend>
            {offered.map((day) => (
              <label key={day.tradingDay} className="tick">
                <input
                  type="checkbox"
                  checked={form.days.includes(day.tradingDay)}
                  onChange={(event) =>
                    set({
                      days: event.target.checked
                        ? [...form.days, day.tradingDay]
                        : form.days.filter((each) => each !== day.tradingDay),
                    })
                  }
                />{' '}
                {formatDay(day.tradingDay)}
                {BigInt(day.differenceKobo) < 0n
                  ? `: ₦${formatNaira(-BigInt(day.differenceKobo))} to lodge`
                  : ': nothing left to lodge'}
              </label>
            ))}
            {offered.length === 0 ? (
              <p className="muted">No day in this period has cash left to lodge.</p>
            ) : null}
            <label className="tick">
              <input
                type="checkbox"
                checked={everyDay}
                onChange={(event) => setEveryDay(event.target.checked)}
              />{' '}
              Show every day of the period
            </label>
            {form.days.length > 0 ? (
              <p>
                Ticked: <strong>₦{formatNaira(stillToLodge(mine, form.days))}</strong> to lodge.
              </p>
            ) : null}
          </fieldset>
        ) : null}
        <label>
          Bank account
          <select
            className="field"
            required
            value={form.bankAccountId}
            onChange={(event) => set({ bankAccountId: event.target.value })}
          >
            <option value="">Choose the account</option>
            {inUse.map((account) => (
              <option key={account.id} value={account.id}>
                {accountName(account)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Amount (₦)
          <input
            className="field num"
            required
            inputMode="decimal"
            value={form.amount}
            onChange={(event) => set({ amount: event.target.value })}
          />
        </label>
        <label>
          Teller number or reference
          <input
            className="field"
            required
            maxLength={60}
            value={form.reference}
            onChange={(event) => set({ reference: event.target.value })}
          />
        </label>
        <label>
          Day it was lodged
          <input
            className="field"
            type="date"
            required
            max={today}
            value={form.lodgedOn}
            onChange={(event) => set({ lodgedOn: event.target.value })}
          />
        </label>
        <label>
          Note (optional)
          <input
            className="field"
            maxLength={300}
            value={form.note}
            onChange={(event) => set({ note: event.target.value })}
          />
        </label>
        <label>
          Photo of the slip (optional)
          <input
            key={id}
            className="field"
            type="file"
            accept="image/*"
            onChange={(event) => setSlip(event.target.files?.[0] ?? null)}
          />
        </label>
        <button type="submit" className="btn" disabled={busy}>
          Record lodgement
        </button>
      </form>
    </Card>
  );
}

/** RPT-09: the business's bank accounts. */
export function BankAccountsCard({
  accounts,
  onAdd,
  onArchive,
}: {
  accounts: readonly BankAccount[];
  onAdd: (input: BankAccountInput) => Promise<boolean>;
  onArchive: (account: BankAccount, archived: boolean) => void;
}) {
  const blank = { bankName: '', name: '', lastDigits: '' };
  const [form, setForm] = useState(blank);
  const set = (more: Partial<typeof blank>) => setForm((was) => ({ ...was, ...more }));
  return (
    <Card
      title="Bank accounts"
      sub="Where the cash is lodged. Only the last four digits of the number are kept. An archived account keeps its lodgements."
    >
      <Writes>
        <form
          className="limits"
          onSubmit={(event) => {
            event.preventDefault();
            void onAdd(form).then((done) => {
              if (done) setForm(blank);
            });
          }}
        >
          <label>
            Bank
            <input
              className="field"
              required
              maxLength={60}
              value={form.bankName}
              onChange={(event) => set({ bankName: event.target.value })}
            />
          </label>
          <label>
            What you call the account
            <input
              className="field"
              required
              maxLength={60}
              value={form.name}
              onChange={(event) => set({ name: event.target.value })}
            />
          </label>
          <label>
            Last four digits (optional)
            <input
              className="field num"
              inputMode="numeric"
              pattern="[0-9]{4}"
              title="The last four digits of the account number"
              value={form.lastDigits}
              onChange={(event) => set({ lastDigits: event.target.value })}
            />
          </label>
          <button type="submit" className="btn">
            Add account
          </button>
        </form>
      </Writes>
      <DataTable
        columns={useReadColumns<Column<BankAccount>>([
          {
            label: 'Account',
            title: true,
            cell: (row) => (
              <>
                {accountName(row)} {row.archived ? <Chip tone="plain">Archived</Chip> : null}
              </>
            ),
          },
          {
            label: 'Actions',
            action: true,
            cell: (row) => (
              <>
                <button
                  type="button"
                  className="btn alt"
                  onClick={() => onArchive(row, !row.archived)}
                >
                  {row.archived ? 'Use again' : 'Archive'}
                </button>
              </>
            ),
          },
        ])}
        rows={accounts}
        rowKey={(row) => row.id}
        empty="The accounts you add appear here."
      />
    </Card>
  );
}
