import { describe, expect, it } from 'vitest';
import {
  appliesFrom,
  compareTerms,
  renewalFor,
  rolloutFor,
  rolloutOutcome,
  type PlanTerms,
  type PlanVersionRef,
  type RolloutRef,
  type SubscriberRef,
} from './plan-changes.js';

const growth: PlanTerms = {
  pricePerStationKobo: 7_000_000n,
  features: { 'forecourt.shifts': true, 'mart.pos': true },
  limits: { stations: null, users: 40n },
};
const at = (day: string) => new Date(`${day}T00:00:00+01:00`);

describe('BR-SUB-07 BR-SUB-08 what a change gives and takes', () => {
  it('BR-SUB-07 a lower price, a higher limit and a new feature only add', () => {
    const before = { ...growth, features: { 'forecourt.shifts': true } };
    expect(
      compareTerms(before, {
        pricePerStationKobo: 6_500_000n,
        features: growth.features,
        limits: { stations: null, users: null },
      }),
    ).toEqual({
      gains: [
        'Price: ₦70,000.00 to ₦65,000.00 a station a month',
        'Mart till',
        'Users: 40 a station to unlimited',
      ],
      losses: [],
    });
  });

  it('BR-SUB-08 a higher price, a lower limit and a removed feature take value away', () => {
    const { gains, losses } = compareTerms(growth, {
      pricePerStationKobo: 7_500_000n,
      features: { 'forecourt.shifts': true, 'mart.pos': false },
      limits: { stations: 10n, users: 40n, devices: 5n },
    });
    expect(losses).toEqual([
      'Price: ₦70,000.00 to ₦75,000.00 a station a month',
      'Mart till',
      'Stations: unlimited to 10',
    ]);
    expect(gains).toEqual(['Devices: none to 5 a station']);
  });

  it('BR-SUB-06 the same terms change nothing', () => {
    expect(compareTerms(growth, { ...growth })).toEqual({ gains: [], losses: [] });
  });
});

describe('BR-SUB-07 BR-SUB-08 ADM-10 who gets it when', () => {
  const adds = { gains: ['Mart till'], losses: [] };
  const mixed = { gains: ['Mart till'], losses: ['Price'] };
  it('BR-SUB-07 what only adds applies to everybody at once', () => {
    expect(rolloutOutcome('renewal', adds, true)).toBe('now');
    expect(rolloutOutcome('grandfather', adds, true)).toBe('now');
    expect(rolloutOutcome('renewal', adds, false)).toBe('now');
  });
  it('BR-SUB-08 what takes anything away waits for a renewal, or never comes', () => {
    expect(rolloutOutcome('renewal', mixed, true)).toBe('renewal');
    expect(rolloutOutcome('grandfather', mixed, true)).toBe('stays');
    expect(rolloutOutcome('renewal', mixed, false)).toBe('stays');
  });
  it('ADM-10 BR-SUB-10 a move always waits for its notice', () => {
    expect(rolloutOutcome('move', adds, true)).toBe('renewal');
    expect(rolloutOutcome('move', mixed, true)).toBe('renewal');
    expect(rolloutOutcome('move', adds, false)).toBe('stays');
  });
});

describe('BR-SUB-08 the first renewal 30 days after notice', () => {
  const from = appliesFrom(at('2027-03-10'));
  const monthly = { interval: 'monthly', anchorDay: 31 } as const;
  it('BR-SUB-08 a renewal 21 days later is too early, and the next one applies it', () => {
    expect(from).toEqual(at('2027-04-09'));
    expect(renewalFor({ ...monthly, endsAt: at('2027-03-31') }, from)).toEqual(at('2027-04-30'));
  });
  it('BR-SUB-08 a renewal exactly 30 days later is late enough', () => {
    expect(renewalFor({ ...monthly, endsAt: from }, from)).toEqual(from);
  });
  it('BR-SUB-08 a year that was paid for is never cut short', () => {
    const endsAt = at('2028-01-15');
    expect(renewalFor({ endsAt, interval: 'annual', anchorDay: 15 }, from)).toEqual(endsAt);
  });
});

describe('ADM-05 ADM-10 what a rollout means for one business', () => {
  const version = (plan: string, n: number, price: bigint): PlanVersionRef => ({
    id: `${plan}${n}`,
    planId: plan,
    version: n,
    terms: { ...growth, pricePerStationKobo: price },
  });
  const [v1, dearer, cheaper] = [version('g', 1, 70n), version('g', 2, 80n), version('g', 3, 60n)];
  const starter = version('s', 1, 40n);
  const rollout = (to: PlanVersionRef, over: Partial<RolloutRef> = {}): RolloutRef => ({
    mode: 'renewal',
    fromVersionId: null,
    to,
    ...over,
  });
  const on = (current: PlanVersionRef, over: Partial<SubscriberRef> = {}): SubscriberRef => ({
    current,
    next: null,
    pending: null,
    paysForPlan: true,
    ...over,
  });

  it('BR-SUB-06 another plan, or a business on a newer version, is not concerned', () => {
    expect(rolloutFor(rollout(dearer), on(starter))).toBeNull();
    expect(rolloutFor(rollout(dearer), on(cheaper))).toBeNull();
  });
  it('BR-SUB-07 a better version replaces the one it is on, and a worse one it was told of', () => {
    expect(rolloutFor(rollout(cheaper), on(v1, { pending: { to: dearer } }))).toMatchObject({
      outcome: 'now',
      setCurrent: true,
      dropPending: true,
    });
  });
  it('BR-SUB-08 one worse change after another gives a new notice; one that is no worse does not', () => {
    const pending = { to: dearer };
    expect(rolloutFor(rollout(version('g', 3, 90n)), on(v1, { pending }))).toMatchObject({
      outcome: 'renewal',
      dropPending: true,
      sameNotice: false,
    });
    expect(rolloutFor(rollout(version('g', 3, 75n)), on(v1, { pending }))).toMatchObject({
      outcome: 'renewal',
      dropPending: true,
      sameNotice: true,
    });
    const kept = rollout(version('g', 3, 90n), { mode: 'grandfather' });
    expect(rolloutFor(kept, on(v1, { pending }))).toMatchObject({
      outcome: 'stays',
      dropPending: false,
    });
  });
  it('BR-SUB-05 an owner who is leaving for another plan is told nothing about the old one', () => {
    expect(rolloutFor(rollout(dearer), on(v1, { next: starter }))).toMatchObject({
      outcome: 'stays',
      setCurrent: false,
    });
    // But what only adds still counts until then.
    expect(rolloutFor(rollout(cheaper), on(v1, { next: starter }))).toMatchObject({
      outcome: 'now',
      setCurrent: true,
      setNext: false,
    });
  });
  it('ADM-10 a move is about one version only', () => {
    const move = rollout(starter, { mode: 'move', fromVersionId: v1.id });
    expect(rolloutFor(move, on(v1))).toMatchObject({ outcome: 'renewal', setCurrent: false });
    expect(rolloutFor(move, on(dearer))).toBeNull();
  });
});
