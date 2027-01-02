import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPhoneReports,
  hermesFrames,
  KEEP_MS,
  MOST_WAITING,
  type PhoneReportStore,
} from './phone.js';

// NFR-13: the phone's half, with the SDK's own envelope and a stand-in for the network and the file.

let file: string | null = null;
let online = true;
let answer = 200;
const sent: string[] = [];
const store: PhoneReportStore = {
  read: async () => file,
  write: async (text) => void (file = text),
  readNow: () => file,
  writeNow: (text) => void (file = text),
};
const make = (more: object = {}) =>
  createPhoneReports({
    dsn: 'https://public@errors.example.com/3',
    release: 'station@0.3.0+abc1234',
    environment: 'staging',
    store,
    tags: () => ({ tenant_id: '0193f5d2-0000-4000-8000-000000000001' }),
    fetch: (async (_: string, { body }: { body: string }) => {
      if (!online) throw new TypeError('Network request failed');
      if (answer === 200) sent.push(body);
      return new Response('{}', { status: answer });
    }) as unknown as typeof fetch,
    ...more,
  });
const waiting = () =>
  JSON.parse(file ?? '[]') as { exception: { values: { value: string }[] }; level: string }[];
const settle = async () => {
  await vi.advanceTimersByTimeAsync(2_500);
  await vi.waitFor(() => undefined);
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(async () => {
  // Loaded before the clock stands still.
  await import('@sentry/core');
  vi.useFakeTimers({ now: new Date('2027-01-02T08:00:00Z') });
  file = null;
  online = true;
  answer = 200;
  sent.length = 0;
});
afterEach(() => vi.useRealTimers());

describe('NFR-13 errors of the station app', () => {
  it('NFR-13 NFR-08 goes with its release and business, without name, number, amount, PIN or token', async () => {
    const reports = make();
    reports.error(
      new TypeError(
        'Cannot save Bisi Adeyemi, ₦12,500, 08031234567, pin: 4821, Bearer abcdefghij.klmnop',
      ),
      { logger: 'till.save' },
    );
    await settle();
    await reports.send();
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/Bisi|Adeyemi|12,500|0803|4821|abcdefghij/);
    expect(sent[0]).toContain('"infer_ip":"never"');
    const event = JSON.parse(sent[0]!.trim().split('\n').at(-1)!) as object;
    expect(event).toMatchObject({
      release: 'station@0.3.0+abc1234',
      environment: 'staging',
      tags: {
        app: 'station',
        logger: 'till.save',
        tenant_id: '0193f5d2-0000-4000-8000-000000000001',
      },
      exception: { values: [{ type: 'TypeError' }] },
    });
    expect(waiting()).toEqual([]);
  });

  it('NFR-13 an error made offline waits, and goes once when the server is reached', async () => {
    online = false;
    const reports = make();
    reports.error(new Error('first fault'));
    await settle();
    expect(waiting()).toHaveLength(1);
    // The app was closed in between: another one sends it.
    online = true;
    const later = make();
    await Promise.all([later.send(), later.send()]);
    expect(sent).toHaveLength(1);
    expect(waiting()).toEqual([]);
  });

  it('NFR-13 at most 20 wait, the newest, and none older than 14 days', async () => {
    online = false;
    const reports = make();
    const letters = [...'abcdefghijklmnopqrstuvwxy'];
    for (const letter of letters) reports.error(new Error(`fault ${letter}`));
    await settle();
    expect(waiting()).toHaveLength(MOST_WAITING);
    expect(waiting().at(-1)!.exception.values[0]!.value).toBe('fault y');
    vi.setSystemTime(Date.now() + KEEP_MS + 1);
    online = true;
    await make().send();
    expect(sent).toEqual([]);
  });

  it('NFR-13 does nothing in the turn of the error, so it never slows a sale', () => {
    const read = vi.fn(store.read);
    const error = new Error('x');
    const stack = vi.fn(() => 'Error: x');
    Object.defineProperty(error, 'stack', { get: stack });
    make({ store: { ...store, read } }).error(error);
    expect(read).not.toHaveBeenCalled();
    expect(stack).not.toHaveBeenCalled();
  });

  it('NFR-13 an error that ends the app is kept at once', () => {
    make().fatal(new RangeError('too deep'));
    expect(waiting()).toMatchObject([{ level: 'fatal' }]);
  });

  it('NFR-13 no connection and a refusal of our API are not errors of the app; a fault of it is', async () => {
    online = false;
    const reports = make();
    reports.error(new TypeError('Network request failed'));
    reports.error(Object.assign(new Error('refused'), { status: 409 }));
    reports.error(Object.assign(new Error('fault there'), { status: 500 }));
    await settle();
    expect(waiting()).toHaveLength(1);
  });

  it('NFR-13 what GlitchTip refuses is not tried for ever, and what it has no room for waits', async () => {
    answer = 429;
    const reports = make();
    reports.error(new Error('fault'));
    await settle();
    expect(waiting()).toHaveLength(1);
    answer = 400;
    await reports.send();
    expect(waiting()).toEqual([]);
  });

  it('NFR-13 a broken file is no error of its own, and without an address nothing is kept', async () => {
    file = '[{"half';
    online = false;
    make().error(new Error('fault'));
    await settle();
    expect(waiting()).toHaveLength(1);
    file = null;
    const off = make({ dsn: '' });
    off.error(new Error('fault'));
    off.fatal(new Error('fault'));
    await settle();
    expect(file).toBeNull();
  });

  it('NFR-13 reads where it happened from a build’s stack', () => {
    const stack = [
      'Error: x',
      '    at save (address at index.android.bundle:1:12345)',
      '    at anonymous (native)',
      '    at press (address at index.android.bundle:1:99)',
    ].join('\n');
    expect(hermesFrames(stack)).toMatchObject([
      { function: 'press', colno: 99 },
      { function: 'save', filename: 'index.android.bundle', lineno: 1, colno: 12345 },
    ]);
  });
});
