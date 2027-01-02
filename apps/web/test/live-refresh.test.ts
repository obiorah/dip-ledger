// PERF-5: a new record shows on an open Home within 60 seconds, without loading more often than every 30.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ANYWAY_MS, LEAST_MS, liveRefresh, type VisibleDocument } from '../lib/live-refresh';

const SECOND = 1_000;
let listener: (() => void) | null;
let doc: VisibleDocument;
let connected: boolean;
const loads: number[] = [];
const start = (random = () => 0.999) =>
  liveRefresh(
    doc,
    () => loads.push(Date.now()),
    () => connected,
    random,
  );

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  listener = null;
  connected = true;
  loads.length = 0;
  doc = {
    visibilityState: 'visible',
    addEventListener: (_type, fn) => (listener = fn),
    removeEventListener: () => (listener = null),
  };
});
afterEach(() => vi.useRealTimers());

it('PERF-5 a record shows within 40 seconds, at whatever moment it was made', () => {
  const live = start();
  for (let second = 1; second < 600; second++) {
    vi.advanceTimersByTime(SECOND);
    if (second % 97 !== 0) continue;
    const made = Date.now();
    live.changed();
    vi.advanceTimersByTime(40 * SECOND);
    second += 40;
    expect(loads.at(-1)! - made).toBeGreaterThanOrEqual(0);
    expect(loads.at(-1)! - made).toBeLessThanOrEqual(40 * SECOND);
  }
  live.stop();
});

it('PERF-5 a busy business loads an open Home at most once every 30 seconds', () => {
  const live = start(Math.random);
  for (let second = 0; second < 600; second++) {
    live.changed();
    vi.advanceTimersByTime(SECOND);
  }
  live.stop();
  const gaps = loads.slice(1).map((at, index) => at - loads[index]!);
  expect(Math.min(loads[0]!, ...gaps)).toBeGreaterThanOrEqual(LEAST_MS);
  expect(loads.length).toBeGreaterThan(13);
});

it('PERF-5 dashboards told at one moment do not all ask at one moment', () => {
  const pages = Array.from({ length: 20 }, (_, index) => start(() => index / 20));
  vi.advanceTimersByTime(60 * SECOND);
  for (const page of pages) page.changed();
  vi.advanceTimersByTime(10 * SECOND);
  expect(loads).toHaveLength(20);
  expect(Math.max(...loads) - Math.min(...loads)).toBe(9_500);
  for (const page of pages) page.stop();
});

it('PERF-5 nothing loads while the tab is hidden; coming back loads', () => {
  const live = start();
  live.changed();
  doc.visibilityState = 'hidden';
  listener!();
  for (let minute = 0; minute < 30; minute++) {
    live.changed();
    vi.advanceTimersByTime(60 * SECOND);
  }
  expect(loads).toEqual([]);
  doc.visibilityState = 'visible';
  listener!();
  vi.advanceTimersByTime(0);
  expect(loads).toHaveLength(1);
  live.stop();
  expect(listener).toBeNull();
});

it('PERF-5 without the live connection the page asks by itself within 60 seconds', () => {
  connected = false;
  const live = start();
  vi.advanceTimersByTime(600 * SECOND);
  live.stop();
  const gaps = loads.slice(1).map((at, index) => at - loads[index]!);
  expect(Math.max(loads[0]!, ...gaps)).toBeLessThanOrEqual(60 * SECOND);
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(LEAST_MS);
});

it('RPT-01 with the connection and no record it loads every five minutes all the same', () => {
  const live = start();
  vi.advanceTimersByTime(ANYWAY_MS * 3);
  live.stop();
  expect(loads.length).toBeGreaterThanOrEqual(2);
  expect(loads.length).toBeLessThanOrEqual(3);
});
