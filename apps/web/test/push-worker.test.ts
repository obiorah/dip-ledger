import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

const PUBLIC = join(__dirname, '..', 'public');

it('NFR-16 NOT-01 a web push shows the Dip Ledger mark and badge, which the app serves', async () => {
  const listeners: Record<string, (event: unknown) => void> = {};
  const showNotification = vi.fn(() => Promise.resolve());
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners[type] = listener;
    },
    registration: { showNotification },
  };
  new Function('self', readFileSync(join(PUBLIC, 'push-worker.js'), 'utf8'))(self);
  let shown: Promise<unknown> | undefined;
  listeners.push!({
    data: {
      json: () => ({ notificationId: 'n1', title: 'Cash difference', body: 'Waits for you.' }),
    },
    waitUntil: (promise: Promise<unknown>) => (shown = promise),
  });
  await shown;
  expect(showNotification).toHaveBeenCalledWith('Cash difference', {
    body: 'Waits for you.',
    tag: 'n1',
    icon: '/brand/dipledger-mark-512.png',
    badge: '/brand/dipledger-badge-mono.png',
  });
  expect(existsSync(join(PUBLIC, 'brand', 'dipledger-mark-512.png'))).toBe(true);
  expect(existsSync(join(PUBLIC, 'brand', 'dipledger-badge-mono.png'))).toBe(true);
});
