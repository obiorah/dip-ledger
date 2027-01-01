// RPT-01, RPT-14 (web redesign part B, README section 7): the rest of Home.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { OverviewTrend } from '@dip-ledger/contracts';
import {
  DayPicker,
  LastWeek,
  pickedDay,
  RestOfDay,
  SalesByDay,
  ShortThisWeek,
} from '../components/dashboard';
import { alertsText } from '@dip-ledger/domain';
import { axisSteps, axisText } from '../lib/axis';
import { dayFigures } from './support-overview';

const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const amount = (valueKobo: bigint, litresMilli: bigint) => ({
  valueKobo: valueKobo.toString(),
  litresMilli: litresMilli.toString(),
});
/** 11 to 24 December 2026; `other` sells LPG: a value and no litres. */
const days = (other = 0n): OverviewTrend['days'] =>
  Array.from({ length: 14 }, (_, index) => {
    const pms = BigInt(index + 1) * 10_000_000n;
    return {
      tradingDay: `2026-12-${11 + index}`,
      pms: amount(pms, pms / 50n),
      ago: amount(5_000_000n, 50_000n),
      other: amount(other, 0n),
      total: amount(pms + 5_000_000n + other, pms / 50n + 50_000n),
      shopKobo: '0',
      recorded: true,
    };
  });

describe('RPT-01 Sales by day', () => {
  it('RPT-01 the axis starts at zero with three or four round steps and holds the largest day', () => {
    expect(axisSteps(435_000_000n, 100n)).toEqual([0n, 200_000_000n, 400_000_000n, 600_000_000n]);
    for (const largest of [1n, 99n, 1_234n, 40_000n, 777_777_777n, 98_765_432_100n]) {
      const steps = axisSteps(largest, 100n);
      expect([4, 5]).toContain(steps.length);
      expect(steps.at(-1)! >= largest).toBe(true);
    }
    expect(axisText(200_000_000n, 'naira')).toBe('₦2m');
    expect(axisText(50_000_000n, 'naira')).toBe('₦500k');
    expect(axisText(150_000_000n, 'naira')).toBe('₦1.5m');
    // No two steps of one axis read the same.
    for (const largest of [450_000_000n, 159_575_000n, 1_200_000_000n, 99_999n]) {
      const words = axisSteps(largest, 100n).map((step) => axisText(step, 'naira'));
      expect(new Set(words).size).toBe(words.length);
    }
    expect(axisText(20_000_000n, 'litre')).toBe('20,000');
  });

  it('RPT-01 each day is a target that says both products and the total, and a table has the same', () => {
    const html = renderToStaticMarkup(<SalesByDay days={days()} today="2026-12-24" />);
    expect(html.match(/role="img" tabindex="0"/gi)).toHaveLength(14);
    expect(html).toContain(
      'aria-label="Today: PMS ₦1,400,000.00, AGO ₦50,000.00, total ₦1,450,000.00"',
    );
    expect(html.match(/plot-day running/g)).toHaveLength(1);
    expect(text(html)).toContain('Today is still running.');
    expect(text(html.split('<table>')[1]!)).toContain(
      'Wed 23 Dec 2026 ₦1,300,000.00 ₦50,000.00 ₦1,350,000.00',
    );
    expect(text(html)).not.toContain('Other fuels');
  });

  it('RPT-01 other fuels are a slate part of their own, only when one sold; a past day is not running', () => {
    const html = renderToStaticMarkup(<SalesByDay days={days(1_000_000n)} today={null} />);
    expect(html).toContain('class="fuel-other"');
    expect(html).toContain('Other fuels ₦10,000.00');
    expect(html).not.toContain('running');
  });

  it('RPT-01 a day with no shift says "Not recorded", never ₦0.00', () => {
    const zero = { pms: amount(0n, 0n), ago: amount(0n, 0n), total: amount(0n, 0n) };
    const shown = days().map((day, index) =>
      index === 12 ? { ...day, ...zero, recorded: false } : day,
    );
    const html = renderToStaticMarkup(<SalesByDay days={shown} today={null} />);
    expect(html).toContain('aria-label="Wed 23 Dec 2026: Not recorded"');
    expect(text(html.split('<table>')[1]!)).toContain(
      'Wed 23 Dec 2026 Not recorded Not recorded Not recorded',
    );
    expect(html).not.toContain('₦0.00');
  });

  it('RPT-01 no sale in the days is said, not drawn', () => {
    const none = days().map((day) => ({
      ...day,
      pms: amount(0n, 0n),
      ago: amount(0n, 0n),
      total: amount(0n, 0n),
    }));
    expect(text(renderToStaticMarkup(<SalesByDay days={none} today={null} />))).toContain(
      'No fuel sale in these days.',
    );
  });
});

describe('RPT-01 the week and the day', () => {
  it('RPT-01 which station is short this week: size as a bar, short or over in words', () => {
    const html = renderToStaticMarkup(
      <ShortThisWeek
        trend={{
          days: days(),
          week: [
            { stationId: 'l', name: 'Lekki', differenceKobo: '-2000000' },
            { stationId: 'i', name: 'Ikeja', differenceKobo: '500000' },
            { stationId: 'a', name: 'Ajah', differenceKobo: null },
          ],
          lastWeek: null,
        }}
      />,
    );
    expect(text(html)).toContain('Fri 18 Dec 2026 to Thu 24 Dec 2026');
    expect(text(html)).toContain('Lekki Short ₦20,000.00');
    expect(text(html)).toContain('Ajah Not counted yet');
    expect(html).toContain('class="pay-fill short" style="width:100.0%"');
    expect(html).toContain('class="pay-fill" style="width:25.0%"');
  });

  it('RPT-01 against the same weekday last week, today up to the same time; hidden without one', () => {
    const said = (lastWeek: OverviewTrend['lastWeek']) =>
      text(renderToStaticMarkup(<LastWeek lastWeek={lastWeek} />)).trim();
    expect(
      said({ tradingDay: '2026-12-17', changeTenths: '-220', upTo: '2026-12-24T15:40:00Z' }),
    ).toBe('22.0% less than last Thursday up to 4:40 pm');
    expect(said({ tradingDay: '2026-12-17', changeTenths: '5', upTo: null })).toBe(
      '0.5% more than last Thursday',
    );
    expect(said({ tradingDay: '2026-12-17', changeTenths: '0', upTo: null })).toBe(
      'The same as last Thursday',
    );
    expect(said(null)).toBe('');
  });

  it('RPT-01 one station has the rest of its day; nothing recorded is words, never ₦0.00', () => {
    const none = text(renderToStaticMarkup(<RestOfDay figures={dayFigures()} />));
    expect(none).toContain('Card difference No total entered');
    expect(none).toContain('Stock loss or gain No dips yet');
    expect(none).toContain('Open alerts None');
    const nobody = text(
      renderToStaticMarkup(
        <RestOfDay
          figures={dayFigures({
            fuelRecorded: false,
            shopKobo: null,
            toLodgeKobo: null,
            expenses: { approvedKobo: null, pendingKobo: '0' },
          })}
        />,
      ),
    );
    expect(nobody).toContain('Shop sales Not recorded');
    expect(nobody).toContain('Cash to lodge Not recorded');
    expect(nobody).toContain('Expenses Not recorded');
    expect(nobody).not.toContain('₦');
    expect(
      alertsText([
        { kind: 'tank', count: 1 },
        { kind: 'expense', count: 3 },
      ]),
    ).toBe('1 tank beyond its limit, 3 expenses to decide');
  });

  it('RPT-01 the picked day is a real day before today; anything else is today', () => {
    expect(pickedDay('2026-12-23', '2026-12-24')).toBe('2026-12-23');
    for (const wrong of ['2026-12-24', '2027-01-01', '2026-02-30', 'x', null])
      expect(pickedDay(wrong, '2026-12-24')).toBeNull();
    const html = renderToStaticMarkup(
      <DayPicker value="2026-12-23" today="2026-12-24" onChange={() => undefined} />,
    );
    expect(html).toContain('max="2026-12-24"');
    expect(html).toContain('>Today</button>');
  });
});
