import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetPush, resumePush, startPush, stopPush, type PushBrowser } from '../lib/push';

let subscribed: string | null;
let stored: Map<string, string>;
let permission: NotificationPermission;
const api = {
  pushSettings: vi.fn(),
  pushOn: vi.fn(),
  pushOff: vi.fn(),
};

function browser(): PushBrowser {
  const subscription = () =>
    subscribed === null
      ? null
      : {
          endpoint: subscribed,
          toJSON: () => ({ endpoint: subscribed, keys: { p256dh: 'p', auth: 'a' } }),
          unsubscribe: () => {
            subscribed = null;
            return Promise.resolve(true);
          },
        };
  const registration = {
    pushManager: {
      getSubscription: () => Promise.resolve(subscription()),
      subscribe: () => {
        subscribed = 'https://push/new';
        return Promise.resolve(subscription());
      },
    },
  };
  return {
    serviceWorker: {
      getRegistration: () => Promise.resolve(registration),
      register: () => Promise.resolve(registration),
      ready: Promise.resolve(registration),
    } as unknown as ServiceWorkerContainer,
    notification: {
      get permission() {
        return permission;
      },
      requestPermission: () => Promise.resolve(permission),
    },
    storage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => void stored.set(key, value),
      removeItem: (key) => void stored.delete(key),
    },
  };
}

beforeEach(() => {
  subscribed = null;
  stored = new Map();
  permission = 'granted';
  api.pushSettings.mockReset().mockResolvedValue({ vapidPublicKey: 'key' });
  api.pushOn.mockReset().mockResolvedValue(undefined);
  api.pushOff.mockReset().mockResolvedValue(undefined);
});

describe('push messages in this browser', () => {
  it('NOT-07 turns on, stays on for the same person and tells the server again', async () => {
    const here = browser();
    expect(await resumePush(api, here, 'adaeze')).toBe('off');
    expect(await startPush(api, here, 'adaeze')).toBe('on');
    const input = {
      kind: 'browser',
      endpoint: 'https://push/new',
      keys: { p256dh: 'p', auth: 'a' },
    };
    expect(api.pushOn).toHaveBeenLastCalledWith(input);
    expect(await resumePush(api, here, 'adaeze')).toBe('on');
    expect(api.pushOn).toHaveBeenCalledTimes(2);
  });

  it('NOT-07 drops a colleague’s push messages when someone else opens the back office here', async () => {
    const here = browser();
    await startPush(api, here, 'adaeze');
    expect(await resumePush(api, here, 'tunde')).toBe('off');
    expect(subscribed).toBeNull();
    expect(api.pushOn).toHaveBeenCalledTimes(1);
  });

  it('NOT-07 signing out and turning off leave nothing in the browser', async () => {
    const here = browser();
    await startPush(api, here, 'adaeze');
    await forgetPush(here);
    expect([subscribed, stored.size]).toEqual([null, 0]);
    await startPush(api, here, 'adaeze');
    expect(await stopPush(api, here)).toBe('off');
    expect(api.pushOff).toHaveBeenCalledWith('https://push/new');
    expect([subscribed, stored.size]).toEqual([null, 0]);
  });

  it('NOT-07 is not offered without keys, and says when the browser blocks it', async () => {
    permission = 'denied';
    expect(await resumePush(api, browser(), 'adaeze')).toBe('blocked');
    expect(await startPush(api, browser(), 'adaeze')).toBe('blocked');
    expect(subscribed).toBeNull();
    api.pushSettings.mockResolvedValue({ vapidPublicKey: null });
    expect(await resumePush(api, browser(), 'adaeze')).toBe('unavailable');
    expect(await resumePush(api, null, 'adaeze')).toBe('unavailable');
  });

  it('NOT-07 a subscription the server did not take is not kept', async () => {
    api.pushOn.mockRejectedValue(new Error('offline'));
    await expect(startPush(api, browser(), 'adaeze')).rejects.toThrow('offline');
    expect([subscribed, stored.size]).toEqual([null, 0]);
  });
});
