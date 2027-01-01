import { expect, it } from 'vitest';
import {
  guideVideos,
  setupOpen,
  setupProgress,
  SETUP_STEPS,
  type SetupFacts,
} from './setup-progress.js';

const empty: SetupFacts = {
  business: { address: null, rcNumber: null, tin: null },
  plannedStations: 2,
  stations: [],
  martItems: 0,
  otherStaff: 0,
  devices: 0,
  closedShifts: 0,
};
const ready = {
  tanks: [{ productId: 'pms', hasChart: true }],
  pumps: 1,
  pricedProductIds: ['pms'],
};
const full: SetupFacts = {
  business: { address: '1 Road', rcNumber: 'RC 1', tin: '1' },
  plannedStations: 1,
  stations: [ready],
  martItems: 1,
  otherStaff: 1,
  devices: 1,
  closedShifts: 1,
};
const missing = (facts: SetupFacts, key: string) =>
  setupProgress(facts, new Set()).find((step) => step.key === key)?.missing;

it('ONB-03 a new business has every step open, in order', () => {
  const steps = setupProgress(empty, new Set());
  expect(steps.map((step) => step.key)).toEqual([...SETUP_STEPS]);
  expect(steps.some((step) => step.done)).toBe(false);
});

it('ONB-03 a step is done from what exists, and opens again when that goes', () => {
  expect(setupProgress(full, new Set()).every((step) => step.done)).toBe(true);
  expect(missing({ ...full, stations: [{ ...ready, tanks: [] }] }, 'tanks')).toBe(
    '1 station without a tank',
  );
  expect(
    missing(
      { ...full, stations: [{ ...ready, tanks: [{ productId: 'pms', hasChart: false }] }] },
      'tanks',
    ),
  ).toBe('1 tank without a dip chart');
});

it('ONB-03 counts the stations against the number given at sign-up', () => {
  expect(missing({ ...full, plannedStations: 3 }, 'stations')).toBe('1 of 3 stations added');
  expect(missing({ ...full, plannedStations: null }, 'stations')).toBeNull();
});

it('ONB-03 every fuel a station has a tank for needs a price there', () => {
  const ago = { ...ready, tanks: [...ready.tanks, { productId: 'ago', hasChart: true }] };
  expect(missing({ ...full, stations: [ready, ago] }, 'prices')).toBe('1 fuel price missing');
});

it('ONB-04 the checklist shows until every step is done or dismissed', () => {
  expect(setupOpen(setupProgress(full, new Set()))).toBe(false);
  const noMart = { ...full, martItems: 0 };
  expect(setupOpen(setupProgress(noMart, new Set()))).toBe(true);
  expect(setupOpen(setupProgress(noMart, new Set(['catalogue'])))).toBe(false);
});

it('ONB-04 a guide video shows only for a step with an https address in the setting', () => {
  expect(guideVideos(undefined).size).toBe(0);
  expect(guideVideos('').size).toBe(0);
  const videos = guideVideos(
    'tanks=https://v.example/t?a=b pumps=javascript:alert(1) other=https://x',
  );
  expect([...videos]).toEqual([['tanks', 'https://v.example/t?a=b']]);
});
