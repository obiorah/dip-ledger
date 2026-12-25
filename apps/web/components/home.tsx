// RPT-01, RPT-14 (web redesign part A, README section 7): the parts of Home. Pure, so the tests render them.
import Link from 'next/link';
import type { Overview, OverviewTotals } from '@dip-ledger/contracts';
import { formatVolume, litresSplit } from '@dip-ledger/domain';
import { naira } from '../lib/setup';
import { Icon } from './Icon';
import { NEEDS_ON_HOME, needText, NOTHING_NEEDS_YOU, type Need } from './needs';
import { differenceOf, Mark } from './ui';

/** "{station} today" for one station, "All stations today" for several. */
export function homeTitle(stations: readonly { name: string }[]): string {
  return stations.length === 1 ? `${stations[0]!.name} today` : 'All stations today';
}

/** W023, CTO answer of 25 Dec 2026: someone with no page in the back office. */
// TODO(PRD-GAP): W023 does not say what Home shows someone with no page. Meanwhile this sentence, kept in one
// place so it is easy to change.
export const NOTHING_FOR_YOU = 'There is nothing for you in the back office yet.';

/** Needs you: up to five, oldest first; "See all" opens the notifications panel with the rest. */
export function NeedsCard({
  needs,
  onShift,
  onSeeAll,
}: {
  needs: readonly Need[];
  onShift: (shiftId: string) => void;
  onSeeAll: () => void;
}) {
  return (
    <section className="card needs" aria-labelledby="needs-you">
      <div className="head needs-head">
        <h2 id="needs-you">Needs you</h2>
        <span className="sm muted">{needText(needs.length)}</span>
      </div>
      {needs.length === 0 ? <p className="need-empty">{NOTHING_NEEDS_YOU}</p> : null}
      {needs.slice(0, NEEDS_ON_HOME).map((need) => (
        <div key={need.key} className="need">
          <span className="ic" aria-hidden="true">
            <Icon name={need.icon} size={20} />
          </span>
          <div>
            <div className="need-title">{need.title}</div>
            <div className="muted need-text">{need.text}</div>
          </div>
          {need.shiftId ? (
            <button
              type="button"
              className={need.action === 'Review' ? 'btn' : 'btn alt'}
              onClick={() => onShift(need.shiftId!)}
            >
              {need.action}
            </button>
          ) : (
            <Link className="btn alt" href={need.href ?? '/'}>
              {need.action}
            </Link>
          )}
        </div>
      ))}
      {needs.length > NEEDS_ON_HOME ? (
        <div className="need-more">
          <button type="button" className="btn alt" onClick={onSeeAll}>
            See all {needs.length}
          </button>
        </div>
      ) : null}
    </section>
  );
}

/** "₦1,234,567" and ".89" apart: the kobo smaller, as in the mockup. */
function BigNaira({ kobo }: { kobo: string }) {
  const text = naira(kobo);
  const dot = text.lastIndexOf('.');
  return (
    <div className="big">
      {text.slice(0, dot)}
      <span className="big-kobo">{text.slice(dot)}</span>
    </div>
  );
}

/** A share in whole per cent, by integers: 0 when there is nothing to share. */
export function percentOf(part: bigint, whole: bigint): number {
  return whole <= 0n ? 0 : Number((part * 100n) / whole);
}

/** A share as a CSS width, to a tenth of a per cent. */
function widthOf(part: bigint, whole: bigint): string {
  if (whole <= 0n) return '0%';
  const tenths = (part * 1000n) / whole;
  return `${tenths / 10n}.${tenths % 10n}%`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function joinNames(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** Under Sales value and Litres: open shifts recorded as totals, and stations whose figures are late. */
export function incompleteNotes(overview: Overview): string[] {
  const notes: string[] = [];
  const atClose = overview.totals.reportAtClose;
  if (atClose > 0)
    notes.push(
      `${plural(atClose, 'open shift')} ${atClose === 1 ? 'reports' : 'report'} at close.`,
    );
  const late = overview.stations.filter((station) => station.lateSync).map((s) => s.name);
  if (late.length > 0)
    notes.push(
      `${joinNames(late)} ${late.length === 1 ? 'has' : 'have'} not synced for six hours, so the total is incomplete.`,
    );
  return notes;
}

/** Under Open shifts now: first names at one station, "Ikeja 1, Lekki 2" across several. */
export function openText(overview: Overview, several: boolean): string {
  const open = overview.shifts.filter((shift) => shift.status === 'open');
  if (open.length === 0) return 'No shift is open now.';
  if (several) {
    const counts = new Map<string, number>();
    for (const shift of open)
      counts.set(shift.stationName, (counts.get(shift.stationName) ?? 0) + 1);
    return [...counts].map(([name, count]) => `${name} ${count}`).join(', ');
  }
  return joinNames(open.map((shift) => (shift.attendantName ?? 'Unknown').split(' ')[0]!));
}

/** The four figures of the day. Sales and litres take closed and open shifts; the difference counted ones. */
export function TodayFigures({ overview, several }: { overview: Overview; several: boolean }) {
  const totals = overview.totals;
  const notes = incompleteNotes(overview);
  const difference = differenceOf(totals.countedShifts > 0 ? totals.cashDifferenceKobo : null);
  return (
    <section className="kpis" aria-label="Today">
      <div className="card">
        <div className="muted kpi-label">Sales value today</div>
        <BigNaira kobo={totals.salesKobo} />
        <p className="sm muted">{notes.length > 0 ? notes.join(' ') : 'Closed and open shifts.'}</p>
      </div>
      <LitresCard totals={totals} notes={notes} />
      <div className="card">
        <div className="muted kpi-label">Cash difference today</div>
        {totals.countedShifts > 0 ? (
          <div className={`big diff ${difference.tone}`}>
            {difference.mark ? <Mark>{difference.mark}</Mark> : null}
            {difference.words}
          </div>
        ) : (
          <div className="big-none">No shift counted yet</div>
        )}
        <p className="sm muted">
          {plural(totals.countedShifts, 'counted shift')}, {totals.waitingShifts} waiting for a
          decision.
        </p>
      </div>
      <div className="card">
        <div className="muted kpi-label">Open shifts now</div>
        <div className="big">{totals.openShifts}</div>
        <p className="sm muted">{openText(overview, several)}</p>
      </div>
    </section>
  );
}

/**
 * RPT-01, CTO answer of 25 Dec 2026: PMS in ink, AGO in amber, every other litre fuel one slate part named
 * in the text; a fuel sold by the kg is never added to litres and has its own line.
 */
export function LitresCard({ totals, notes }: { totals: OverviewTotals; notes: string[] }) {
  const split = litresSplit(
    totals.fuels.map((fuel) => ({
      name: fuel.name,
      presetKey: fuel.presetKey,
      unit: fuel.unit,
      soldMilli: BigInt(fuel.soldMilli),
    })),
  );
  const others = split.otherFuels.reduce((sum, fuel) => sum + fuel.soldMilli, 0n);
  const parts = [
    { key: 'pms', milli: split.pmsMilli },
    { key: 'ago', milli: split.agoMilli },
    { key: 'other', milli: others },
  ].filter((part) => part.milli > 0n);
  return (
    <div className="card">
      <div className="muted kpi-label">Litres sold today</div>
      <div className="big">{formatVolume(split.litresMilli)} L</div>
      <div className="litre-bar" aria-hidden="true">
        {parts.map((part) => (
          <span
            key={part.key}
            className={`litre-part fuel-${part.key}`}
            style={{ width: widthOf(part.milli, split.litresMilli) }}
          />
        ))}
      </div>
      <p className="sm muted litre-legend">
        <span className="nowrap">
          <span className="sw fuel-pms" aria-hidden="true" />
          PMS {formatVolume(split.pmsMilli)} L
        </span>{' '}
        <span className="nowrap">
          <span className="sw fuel-ago" aria-hidden="true" />
          AGO {formatVolume(split.agoMilli)} L
        </span>
        {split.otherFuels.length > 0 ? (
          <>
            {' '}
            <span className="nowrap">
              <span className="sw fuel-other" aria-hidden="true" />
              Other fuels:{' '}
              {split.otherFuels
                .map((fuel) => `${fuel.name} ${formatVolume(fuel.soldMilli)} L`)
                .join(', ')}
            </span>
          </>
        ) : null}
      </p>
      {split.otherUnits.map((fuel) => (
        <p key={fuel.name} className="sm muted">
          {fuel.name} {formatVolume(fuel.soldMilli)} {fuel.unit}, not in the litres.
        </p>
      ))}
      {notes.length > 0 ? <p className="sm muted">{notes.join(' ')}</p> : null}
    </div>
  );
}

/** RPT-01: how customers paid, closed and open shifts; cash is what the sales leave after card and transfer. */
export function PaidCard({ paid }: { paid: OverviewTotals['paid'] }) {
  const methods = [
    { name: 'Cash', kobo: paid.cashKobo },
    { name: 'Card', kobo: paid.cardKobo },
    { name: 'Transfer', kobo: paid.transferKobo },
  ];
  const whole = methods.reduce((sum, method) => sum + BigInt(method.kobo), 0n);
  return (
    <section className="card" aria-labelledby="how-paid">
      <h2 id="how-paid">How customers paid today</h2>
      <p className="sm muted pay-sub">Closed and open shifts</p>
      <div className="pay">
        {methods.map((method) => {
          const part = BigInt(method.kobo);
          return (
            <div key={method.name} className="pay-method">
              <div className="pay-line">
                <span className="pay-name">{method.name}</span>
                <span className="muted">{percentOf(part, whole)}%</span>
              </div>
              <div className="pay-track" aria-hidden="true">
                <div className="pay-fill" style={{ width: widthOf(part, whole) }} />
              </div>
              <div className="num">{naira(method.kobo)}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
