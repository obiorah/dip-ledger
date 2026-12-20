// NOT-07: push messages in this browser. The browser holds one subscription for the site, whoever is signed
// in, so it is kept with the name of the person who turned it on and dropped for anyone else.
import type { Api } from './api';

const OWNER_KEY = 'push-turned-on-by';

type PushApi = Pick<Api, 'pushSettings' | 'pushOn' | 'pushOff'>;

/** What the browser offers; a test passes its own. */
export interface PushBrowser {
  serviceWorker: ServiceWorkerContainer;
  notification: Pick<typeof Notification, 'permission' | 'requestPermission'>;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

export type PushState =
  /** The browser can't, or this environment has no keys for it. */
  | 'unavailable'
  /** The person said no in the browser's own question; only its settings can change that. */
  | 'blocked'
  | 'off'
  | 'on';

export function thisBrowser(): PushBrowser | null {
  if (typeof window === 'undefined') return null;
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window))
    return null;
  return {
    serviceWorker: navigator.serviceWorker,
    notification: Notification,
    storage: localStorage,
  };
}

async function subscriptionIn({ serviceWorker }: PushBrowser): Promise<PushSubscription | null> {
  const registration = await serviceWorker.getRegistration('/');
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/**
 * On opening the back office: a colleague's subscription is dropped, and the person's own is sent again, as
 * it may belong to another of their businesses or an earlier session.
 */
export async function resumePush(
  api: PushApi,
  browser: PushBrowser | null,
  userId: string,
): Promise<PushState> {
  if (!browser) return 'unavailable';
  const { vapidPublicKey } = await api.pushSettings();
  if (!vapidPublicKey) return 'unavailable';
  const subscription = await subscriptionIn(browser);
  if (subscription && browser.storage.getItem(OWNER_KEY) !== userId) await forgetPush(browser);
  else if (subscription && browser.notification.permission === 'granted') {
    await api.pushOn(inputOf(subscription));
    return 'on';
  }
  return browser.notification.permission === 'denied' ? 'blocked' : 'off';
}

/** Only from a click: browsers ask the person for permission then. */
export async function startPush(
  api: PushApi,
  browser: PushBrowser,
  userId: string,
): Promise<PushState> {
  const { vapidPublicKey } = await api.pushSettings();
  if (!vapidPublicKey) return 'unavailable';
  const permission = await browser.notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off';
  await browser.serviceWorker.register('/push-worker.js');
  const { pushManager } = await browser.serviceWorker.ready;
  // One made with an older key of ours can't be kept.
  await (await pushManager.getSubscription())?.unsubscribe();
  const subscription = await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: vapidPublicKey,
  });
  try {
    await api.pushOn(inputOf(subscription));
  } catch (error) {
    await subscription.unsubscribe();
    throw error;
  }
  browser.storage.setItem(OWNER_KEY, userId);
  return 'on';
}

export async function stopPush(api: PushApi, browser: PushBrowser): Promise<PushState> {
  const subscription = await subscriptionIn(browser);
  if (subscription) await api.pushOff(subscription.endpoint);
  await forgetPush(browser);
  return 'off';
}

/** Signing out: the server forgets this session's push messages itself, and the browser stops taking any. */
export async function forgetPush(browser: PushBrowser | null): Promise<void> {
  if (!browser) return;
  browser.storage.removeItem(OWNER_KEY);
  await (await subscriptionIn(browser))?.unsubscribe();
}

function inputOf(subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON();
  return {
    kind: 'browser' as const,
    endpoint: endpoint ?? '',
    keys: { p256dh: keys?.p256dh ?? '', auth: keys?.auth ?? '' },
  };
}
