// RPT-01, RPT-14 (web redesign part B, README section 7 items 2 and 4): Sales by day, Which station is short this week, the
// comparison with last week, the day picker, and the rest of a station's day. Pure, so the tests render them.
'use client';

import { useState } from 'react';
import type {
  Overview,
  OverviewFigures,
  OverviewFuelAmount,
  OverviewTrend,
} from '@dip-ledger/contracts';
import { alertsText, formatTenthsPercent, formatVolume } from '@dip-ledger/domain';
import { axisSteps, axisText } from '../lib/axis';
import { naira } from '../lib/setup';
import { formatClock, formatDay, formatShortDay } from '../lib/time';
import { quantityText } from '../lib/wet-stock';
import { Card, Difference, Mark, Switch } from './ui';
import { usePlanAccess } from './plan-access';

/** RPT-13: what nobody recorded, in words; never ₦0.00. */
export const NotRecorded = () => <span className="muted">Not recorded</span>;

/** An amount, or "Not recorded". */
export function Amount({ kobo }: { kobo: string | null }) {
  return kobo === null ? <NotRecorded /> : <>{naira(kobo)}</>;
}

/** SHF-13: terminals less card sales; words, not ₦0.00, until a total is entered. */
export function CardDay({ kobo }: { kobo: string | null }) {
  return kobo === null ? (
    <span className="muted">No total entered</span>
  ) : (
    <Difference varianceKobo={kobo} />
  );
}

/** WET-07: the day's loss or gain; words while a dip is missing, and LPG by the kilogram on a line of its own. */
export function WetStockDay({ wetStock }: { wetStock: OverviewFigures['wetStock'] }) {
  const { varianceMilli, missing, otherUnits } = wetStock;
  return (
    <>
      {varianceMilli === null ? (
        <span className="muted">No dips yet</span>
      ) : (
        <>
          <span className="nowrap">{quantityText(varianceMilli, 'litre')}</span>
          {missing > 0 ? (
            <small className="muted cell-more">
              {missing} {missing === 1 ? 'tank' : 'tanks'} not dipped
            </small>
          ) : null}
        </>
      )}
      {otherUnits.map((each) => (
        <small key={each.unit} className="muted cell-more">
          {quantityText(each.varianceMilli, each.unit)}
        </small>
      ))}
    </>
  );
}

/** EXP1-05: approved expenses, and beside them what still waits for a decision. */
export function ExpensesDay({ expenses }: { expenses: OverviewFigures['expenses'] }) {
  return (
    <>
      <span className="nowrap">
        <Amount kobo={expenses.approvedKobo} />
      </span>
      {expenses.pendingKobo === '0' ? null : (
        <small className="muted cell-more">{naira(expenses.pendingKobo)} waiting</small>
      )}
    </>
  );
}

/** RPT-01: one station's figures that the four cards above do not show. Several stations have them in Stations today. */
export function RestOfDay({ figures }: { figures: OverviewFigures }) {
  // BIL-08: without the mart in the plan there is no shop to sell.
  const shop = usePlanAccess(['mart.pos']) !== 'none';
  return (
    <Card title="The rest of the day">
      <dl className="facts">
        {shop ? (
          <div>
            <dt className="muted">Shop sales</dt>
            <dd className="num">
              <Amount kobo={figures.shopKobo} />
            </dd>
          </div>
        ) : null}
        <div>
          <dt className="muted">Card difference</dt>
          <dd>
            <CardDay kobo={figures.cardDifferenceKobo} />
          </dd>
        </div>
        <div>
          <dt className="muted">Stock loss or gain</dt>
          <dd className="num">
            <WetStockDay wetStock={figures.wetStock} />
          </dd>
        </div>
        <div>
          <dt className="muted">Expenses</dt>
          <dd className="num">
            <ExpensesDay expenses={figures.expenses} />
          </dd>
        </div>
        <div>
          <dt className="muted">Cash to lodge</dt>
          <dd className="num">
            <Amount kobo={figures.toLodgeKobo} />
          </dd>
        </div>
        <div>
          <dt className="muted">Open alerts</dt>
          <dd>{alertsText(figures.alerts)}</dd>
        </div>
      </dl>
    </Card>
  );
}

/** README section 7: "▲ 12.0% more than last Tuesday up to 4:40 pm". */
export function LastWeek({ lastWeek }: { lastWeek: OverviewTrend['lastWeek'] }) {
  if (!lastWeek) return null;
  const tenths = BigInt(lastWeek.changeTenths);
  const day = formatDay(lastWeek.tradingDay).split(' ')[0]!;
  const size = formatTenthsPercent(Number(tenths < 0n ? -tenths : tenths));
  return (
    <p className="sm compare">
      {tenths === 0n ? null : <Mark>{tenths < 0n ? '▼' : '▲'}</Mark>}
      {tenths === 0n ? 'The same as' : `${size} ${tenths < 0n ? 'less' : 'more'} than`} last {day}
      {lastWeek.upTo ? ` up to ${formatClock(new Date(lastWeek.upTo))}` : ''}
    </p>
  );
}

/** A height or width within a whole, to a tenth of a per cent. */
function shareOf(part: bigint, whole: bigint): string {
  if (whole <= 0n || part <= 0n) return '0%';
  const tenths = (part * 1000n) / whole;
  return `${tenths / 10n}.${tenths % 10n}%`;
}

const FUELS = [
  { key: 'pms', name: 'PMS' },
  { key: 'ago', name: 'AGO' },
  { key: 'other', name: 'Other fuels' },
] as const;

/** README section 7 item 4: stacked bars of plain HTML, and the same figures as a table for screen readers. */
export function SalesByDay({
  days: all,
  today,
}: {
  days: OverviewTrend['days'];
  /** The trading day that still runs, when it is among the days. */
  today: string | null;
}) {
  const [unit, setUnit] = useState<'naira' | 'litre'>('naira');
  const [span, setSpan] = useState<'7' | '14'>('14');
  const days = all.slice(-Number(span));
  const of = (amount: OverviewFuelAmount) =>
    BigInt(unit === 'naira' ? amount.valueKobo : amount.litresMilli);
  const text = (amount: OverviewFuelAmount) =>
    unit === 'naira' ? naira(amount.valueKobo) : `${formatVolume(of(amount))} L`;
  // Nothing recorded is never ₦0.00.
  const ofDay = (day: OverviewTrend['days'][number], key: 'pms' | 'ago' | 'other' | 'total') =>
    day.recorded ? text(day[key]) : 'Not recorded';
  const fuels = FUELS.filter(
    ({ key }) =>
      key !== 'other' ||
      all.some((day) => day.other.valueKobo !== '0' || day.other.litresMilli !== '0'),
  );
  const largest = days.reduce((max, day) => (of(day.total) > max ? of(day.total) : max), 0n);
  const steps = axisSteps(largest, unit === 'naira' ? 100n : 1000n);
  const top = steps.at(-1)!;
  const nameOf = (day: string) => (day === today ? 'Today' : formatShortDay(day));
  const running = days.some((day) => day.tradingDay === today);
  return (
    <Card
      title="Sales by day"
      actions={
        <div className="plot-switches">
          <Switch
            label="Value or litres"
            options={[
              { value: 'naira', label: 'Value' },
              { value: 'litre', label: 'Litres' },
            ]}
            value={unit}
            onChange={setUnit}
          />
          <Switch
            label="Days"
            options={[
              { value: '7', label: '7 days' },
              { value: '14', label: '14 days' },
            ]}
            value={span}
            onChange={setSpan}
          />
        </div>
      }
    >
      <p className="sm muted plot-legend">
        {fuels.map(({ key, name }) => (
          <span key={key} className="nowrap">
            <span className={`sw fuel-${key}`} aria-hidden="true" />
            {name}
          </span>
        ))}
        <span>
          {unit === 'naira' ? 'Fuel sales in naira.' : 'Fuel sales in litres, without LPG.'}
          {running ? ' Today is still running.' : ''}
        </span>
      </p>
      {largest === 0n ? (
        <p>No fuel sale in these days.</p>
      ) : (
        <div className="plot">
          {steps.map((step) => (
            <div
              key={step.toString()}
              className="plot-line"
              style={{ bottom: shareOf(step, top) }}
              aria-hidden="true"
            >
              <span>{axisText(step, unit)}</span>
            </div>
          ))}
          <div className="plot-bars">
            {days.map((day, index) => (
              <div
                key={day.tradingDay}
                className={`plot-day${day.tradingDay === today ? ' running' : ''}${index * 2 >= days.length ? ' late-half' : ''}`}
                role="img"
                tabIndex={0}
                aria-label={`${nameOf(day.tradingDay)}: ${day.recorded ? `${fuels.map(({ key, name }) => `${name} ${text(day[key])}`).join(', ')}, total ${text(day.total)}` : 'Not recorded'}`}
              >
                <div className="plot-stack" style={{ height: shareOf(of(day.total), top) }}>
                  {[...fuels].reverse().map(({ key }) =>
                    of(day[key]) > 0n ? (
                      // A part's share of its own bar: the 2 px gaps come off the parts, not on top of the bar.
                      <i
                        key={key}
                        className={`fuel-${key}`}
                        style={{
                          flexBasis: 0,
                          flexGrow: Number((of(day[key]) * 1000n) / of(day.total)),
                        }}
                      />
                    ) : null,
                  )}
                </div>
                <b className={(days.length - 1 - index) % 2 === 1 ? 'plot-alt' : undefined}>
                  {day.tradingDay === today
                    ? 'Today'
                    : formatShortDay(day.tradingDay).split(' ').slice(1, 3).join(' ')}
                </b>
                <div className="plot-tip" aria-hidden="true">
                  <b>{nameOf(day.tradingDay)}</b>
                  {fuels.map(({ key, name }) => (
                    <div key={key}>
                      <span>{name}</span>
                      <span className="num">{ofDay(day, key)}</span>
                    </div>
                  ))}
                  <div>
                    <span>Total</span>
                    <span className="num">{ofDay(day, 'total')}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="sr-only">
        <table>
          <caption>Fuel sales by day</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              {fuels.map(({ key, name }) => (
                <th key={key} scope="col">
                  {name}
                </th>
              ))}
              <th scope="col">Total</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day.tradingDay}>
                <th scope="row">{nameOf(day.tradingDay)}</th>
                {fuels.map(({ key }) => (
                  <td key={key}>{ofDay(day, key)}</td>
                ))}
                <td>{ofDay(day, 'total')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** README section 7 item 5: each station's cash difference over seven days; the words say short or over. */
export function ShortThisWeek({ trend }: { trend: OverviewTrend }) {
  const size = (kobo: string | null) => {
    const value = BigInt(kobo ?? '0');
    return value < 0n ? -value : value;
  };
  const largest = trend.week.reduce(
    (max, each) => (size(each.differenceKobo) > max ? size(each.differenceKobo) : max),
    0n,
  );
  const [from, to] = [trend.days.at(-7)!.tradingDay, trend.days.at(-1)!.tradingDay];
  return (
    <Card
      title="Which station is short this week?"
      sub={`Cash difference, ${formatShortDay(from)} to ${formatShortDay(to)}`}
    >
      <div className="pay week-short">
        {trend.week.map((each) => (
          <div key={each.stationId} className="pay-method">
            <div className="pay-line">
              <span className="pay-name">{each.name}</span>
              <Difference varianceKobo={each.differenceKobo} />
            </div>
            <div className="pay-track" aria-hidden="true">
              <div
                className={`pay-fill${each.differenceKobo?.startsWith('-') ? ' short' : ''}`}
                style={{ width: shareOf(size(each.differenceKobo), largest) }}
              />
            </div>
          </div>
        ))}
      </div>
      <p className="sm muted">Bars show the size. The words say short or over.</p>
    </Card>
  );
}

/** RPT-01: the day picked in the address, when it is a real day before today; otherwise today. */
export function pickedDay(param: string | null, today: string): string | null {
  if (!param || !/^\d{4}-\d{2}-\d{2}$/.test(param) || param >= today) return null;
  const at = new Date(`${param}T00:00:00Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== param ? null : param;
}

/** RPT-01: a day of the past, kept in the address as `day`, and a way back to today. */
export function DayPicker({
  value,
  today,
  onChange,
}: {
  value: string | null;
  today: string;
  onChange: (day: string) => void;
}) {
  return (
    <>
      <input
        className="field"
        type="date"
        aria-label="Trading day"
        max={today}
        value={value ?? today}
        onChange={(event) => onChange(event.target.value)}
      />
      {value ? (
        <button type="button" className="btn alt" onClick={() => onChange('')}>
          Today
        </button>
      ) : null}
    </>
  );
}

/** The shop sales of several stations, under the four cards' fuel figures. */
export function shopNote(overview: Overview): string {
  const { shopKobo } = overview.figures;
  return shopKobo === null
    ? 'Shop sales: Not recorded.'
    : `Shop sales: ${naira(shopKobo)}, not in this figure.`;
}
