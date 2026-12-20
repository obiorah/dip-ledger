import { Injectable } from '@nestjs/common';
import { sendNotification, WebPushError } from 'web-push';

// Sends push messages (NOT-01): to the Android app through Expo's push service, which hands them to FCM, and
// to browsers with the VAPID keys of this environment.

const EXPO_URL = 'https://exp.host/--/api/v2/push';
const TIMEOUT_MS = 10_000;
/** An alert older than a day is better read in the inbox. */
const KEEP_FOR_SECONDS = 24 * 60 * 60;

export interface PushAddress {
  kind: 'expo' | 'web';
  token: string;
  p256dh: string | null;
  auth: string | null;
}

/** NOT-05: what happened and where, never amounts or names. The app opens the notification by its id. */
export interface PushMessage {
  notificationId: string;
  title: string;
  body: string;
}

export type PushOutcome =
  /** Handed over. Expo says later, against the ticket, whether the phone could be reached. */
  | { kind: 'sent'; ticketId: string | null }
  /** The app was removed or the browser's permission withdrawn: the address will never work again. */
  | { kind: 'gone' };

interface ExpoResult {
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string };
}

const isGone = (result: ExpoResult) => result.details?.error === 'DeviceNotRegistered';
const problem = ({ details, message }: ExpoResult) => details?.error ?? message ?? 'unknown error';

/** null until all three are set; the back office then doesn't offer push. */
export function vapidKeys() {
  const {
    VAPID_PUBLIC_KEY: publicKey,
    VAPID_PRIVATE_KEY: privateKey,
    VAPID_SUBJECT: subject,
  } = process.env;
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

@Injectable()
export class PushService {
  /** Every message handed over, kept only when PUSH_CAPTURE=true (tests). */
  readonly sent: { to: string; message: PushMessage }[] = [];

  /** Throws when it may work another time. */
  async send(to: PushAddress, message: PushMessage): Promise<PushOutcome> {
    if (process.env.PUSH_CAPTURE === 'true') {
      this.sent.push({ to: to.token, message });
      return { kind: 'sent', ticketId: to.kind === 'expo' ? `ticket-${to.token}` : null };
    }
    return to.kind === 'expo' ? this.toApp(to.token, message) : this.toBrowser(to, message);
  }

  private async toApp(token: string, message: PushMessage): Promise<PushOutcome> {
    const { notificationId, title, body } = message;
    const result = await askExpo<ExpoResult>('send', {
      to: token,
      title,
      body,
      data: { notificationId },
      channelId: 'alerts',
      priority: 'high',
      ttl: KEEP_FOR_SECONDS,
    });
    if (result.status === 'ok') return { kind: 'sent', ticketId: result.id ?? null };
    if (isGone(result)) return { kind: 'gone' };
    throw new Error(`Expo: ${problem(result)}`);
  }

  private async toBrowser(to: PushAddress, message: PushMessage): Promise<PushOutcome> {
    const vapidDetails = vapidKeys();
    if (!vapidDetails) throw new Error('The VAPID keys are not set');
    try {
      await sendNotification(
        { endpoint: to.token, keys: { p256dh: to.p256dh ?? '', auth: to.auth ?? '' } },
        JSON.stringify(message),
        { vapidDetails, TTL: KEEP_FOR_SECONDS, urgency: 'high', timeout: TIMEOUT_MS },
      );
      return { kind: 'sent', ticketId: null };
    } catch (error) {
      if (!(error instanceof WebPushError)) throw error;
      if (error.statusCode === 404 || error.statusCode === 410) return { kind: 'gone' };
      throw new Error(`Web push: ${error.statusCode}`, { cause: error });
    }
  }

  /** What became of messages already handed to Expo. A ticket it has nothing on yet is left out. */
  async receipts(
    ticketIds: string[],
  ): Promise<{ ticketId: string; gone: boolean; error: string | null }[]> {
    if (process.env.PUSH_CAPTURE === 'true') return [];
    const found = await askExpo<Record<string, ExpoResult>>('getReceipts', { ids: ticketIds });
    return Object.entries(found).map(([ticketId, result]) => ({
      ticketId,
      gone: isGone(result),
      error: result.status === 'ok' ? null : problem(result),
    }));
  }
}

async function askExpo<T>(path: 'send' | 'getReceipts', body: object): Promise<T> {
  const response = await fetch(`${EXPO_URL}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Expo: ${response.status}`);
  return ((await response.json()) as { data: T }).data;
}
