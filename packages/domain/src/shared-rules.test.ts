// NFR-19: the business rules of Phase 1 whose maths other tests use without naming the rule, each by its words in the PRD.
import { expect, it } from 'vitest';
import { subscriptionState } from './billing.js';
import { withinLimit } from './entitlements.js';
import {
  cashVarianceKobo,
  DEFAULT_VARIANCE_THRESHOLDS,
  nonCashFromSales,
  nozzleResult,
  shiftTotals,
  varianceBand,
  type NozzleShift,
} from './shifts.js';
import { matchCandidates } from './transfer-matches.js';
import { dipVolume, movementsOf } from './wet-stock.js';

const L = (litres: number) => BigInt(litres) * 1000n;
const naira = (amount: number) => BigInt(amount) * 100n;
const at = (time: string) => new Date(`2027-01-02T${time}:00Z`);

/** 1,000 L through the meter at ₦900, of which 20 L went back to the tank. */
const nozzle: NozzleShift = {
  nozzleId: 'n1',
  opening: L(50_000),
  closing: L(51_000),
  segments: [{ from: at('06:00'), priceKobo: naira(900) }],
  pumpTests: [{ at: at('07:00'), returned: L(20) }],
};

it('BR-SHF-02 litres sold = closing meter − opening meter − what a pump test gave back', () => {
  const outcome = nozzleResult(nozzle);
  expect(outcome).toMatchObject({ result: { sold: L(980), returned: L(20) } });
});

it('BR-SHF-07 cash variance = declared − expected: below zero is a shortage', () => {
  expect(cashVarianceKobo(naira(99_500), naira(100_000))).toBe(-naira(500));
  expect(cashVarianceKobo(naira(100_200), naira(100_000))).toBe(naira(200));
});

it('BR-SHF-08 up to ₦1,000 closes by itself, up to ₦10,000 needs a manager, more needs an owner', () => {
  const band = (kobo: bigint) => varianceBand(kobo, DEFAULT_VARIANCE_THRESHOLDS);
  for (const side of [1n, -1n]) {
    expect(band(side * naira(1_000))).toBe('automatic');
    expect(band(side * (naira(1_000) + 1n))).toBe('manager');
    expect(band(side * naira(10_000))).toBe('manager');
    expect(band(side * (naira(10_000) + 1n))).toBe('owner');
  }
});

it('BR-SHF-10 matching a transfer with the bank only names the pair: no amount comes back or moves', () => {
  const transfer = { id: 't1', day: '2027-01-02', amountKobo: naira(5_000) };
  const line = { id: 'l1', day: '2027-01-02', amountKobo: naira(5_000) };
  const { suggested } = matchCandidates([transfer], [line]);
  expect(suggested).toEqual([{ recordId: 't1', lineId: 'l1' }]);
  expect(transfer.amountKobo).toBe(naira(5_000));
});

it('BR-SHF-11 cash in totals mode = expected sales − the totals that were not cash', () => {
  const nonCash = nonCashFromSales([
    { method: 'card', amountKobo: naira(300_000) },
    { method: 'transfer', amountKobo: naira(82_000) },
  ]);
  // 980 L × ₦900 = ₦882,000.
  expect(shiftTotals([nozzle], nonCash)).toMatchObject({
    totals: { expectedSalesKobo: naira(882_000), expectedCashKobo: naira(500_000) },
  });
});

it('BR-SHF-12 a shift that is reopened takes its records back and posts them again; the first ones stay', () => {
  const posted = [{ entryType: 'sale', reversesType: null, quantityMilli: -L(980) }] as const;
  const corrected = [
    ...posted,
    { entryType: 'reversal', reversesType: 'sale', quantityMilli: L(980) },
    { entryType: 'sale', reversesType: null, quantityMilli: -L(950) },
  ] as const;
  expect(movementsOf(posted).meterSalesMilli).toBe(L(980));
  expect(movementsOf(corrected).meterSalesMilli).toBe(L(950));
});

it('BR-WET-05 litres are as observed: a dip is its litres on the chart, without a temperature', () => {
  const chart = [
    { dipMm: 1000, volumeMilli: L(9_000) },
    { dipMm: 1100, volumeMilli: L(10_000) },
  ];
  expect(dipVolume(chart, 1000)).toEqual({ ok: true, volumeMilli: L(9_000) });
  // Only the chart and the millimetres go in.
  expect(dipVolume).toHaveLength(2);
});

it('BR-SUB-03 a business is read-only from the end of its grace days until it pays', () => {
  const unpaid = {
    status: 'active',
    trialEndsAt: null,
    currentPeriodEndsAt: at('00:00'),
    suspendedAt: null,
  } as const;
  const on = (day: string) => subscriptionState(unpaid, new Date(`2027-01-${day}T00:00:00Z`));
  expect(on('08').readOnly).toBe(false);
  expect(on('09')).toMatchObject({ status: 'read_only', readOnly: true });
  const paid = { ...unpaid, currentPeriodEndsAt: new Date('2027-02-09T00:00:00Z') };
  expect(subscriptionState(paid, new Date('2027-01-09T00:00:00Z')).readOnly).toBe(false);
});

it('BR-SUB-04 one more may be made only while the plan’s limit leaves room', () => {
  expect(withinLimit(3n, 2n)).toBe(true);
  expect(withinLimit(3n, 3n)).toBe(false);
  expect(withinLimit(3n, 5n)).toBe(false);
  expect(withinLimit(null, 500n)).toBe(true);
});
