// NOT-01, NOT-05, NOT-07: what is said to Expo and to a browser's push service, and what their answers mean.
import { createECDH, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { PushService } from '../../src/notifications/push.service.js';

const push = new PushService();
const message = {
  notificationId: 'n1',
  title: 'Cash variance to approve',
  body: 'A closed shift at Ikeja waits for your decision.',
};
const phone = { kind: 'expo' as const, token: 'ExponentPushToken[x]', p256dh: null, auth: null };

beforeEach(() => {
  vi.stubEnv('PUSH_CAPTURE', 'false');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('push to the app, through Expo', () => {
  const answer = (body: object, status = 200) => {
    const fetchImpl = vi.fn<(url: string, init: { body: string }) => Promise<Response>>(() =>
      Promise.resolve(Response.json(body, { status })),
    );
    vi.stubGlobal('fetch', fetchImpl);
    return fetchImpl;
  };

  it('NOT-05 sends the title, the body and the notification’s id', async () => {
    const asked = answer({ data: { status: 'ok', id: 'ticket' } });
    expect(await push.send(phone, message)).toEqual({ kind: 'sent', ticketId: 'ticket' });
    const [url, init] = asked.mock.calls[0]!;
    expect(url).toBe('https://exp.host/--/api/v2/push/send');
    expect(JSON.parse(init.body)).toMatchObject({
      to: 'ExponentPushToken[x]',
      title: message.title,
      body: message.body,
      data: { notificationId: 'n1' },
      channelId: 'alerts',
    });
  });

  it('NOT-07 tells an app that is gone from a message to try again', async () => {
    answer({ data: { status: 'error', details: { error: 'DeviceNotRegistered' } } });
    expect(await push.send(phone, message)).toEqual({ kind: 'gone' });
    answer({ data: { status: 'error', details: { error: 'InvalidCredentials' } } });
    await expect(push.send(phone, message)).rejects.toThrow('Expo: InvalidCredentials');
    answer({}, 503);
    await expect(push.send(phone, message)).rejects.toThrow('Expo: 503');
  });

  it('NOT-07 reads the receipts', async () => {
    answer({
      data: {
        a: { status: 'ok' },
        b: { status: 'error', details: { error: 'DeviceNotRegistered' } },
      },
    });
    expect(await push.receipts(['a', 'b', 'c'])).toEqual([
      { ticketId: 'a', gone: false, error: null },
      { ticketId: 'b', gone: true, error: 'DeviceNotRegistered' },
    ]);
  });
});

describe('push to a browser', () => {
  const keys = createECDH('prime256v1');
  const browser = {
    kind: 'web' as const,
    token: 'https://fcm.googleapis.com/fcm/send/x',
    p256dh: keys.generateKeys('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
  /** Stands in for the push service: keeps what it was sent and answers with a status. */
  const answer = (statusCode: number) => {
    const sent: { options: https.RequestOptions; body: Buffer[] }[] = [];
    vi.spyOn(https, 'request').mockImplementation(((
      options: https.RequestOptions,
      respond: (response: unknown) => void,
    ) => {
      const request = new PassThrough();
      const body: Buffer[] = [];
      sent.push({ options, body });
      request.on('data', (chunk: Buffer) => body.push(chunk));
      void once(request, 'end').then(() => {
        const response = Object.assign(new PassThrough(), { statusCode, headers: {} });
        respond(response);
        response.end();
      });
      return request;
    }) as unknown as typeof https.request);
    return sent;
  };
  const withKeys = () => {
    const { publicKey, privateKey } = generateVAPIDKeys();
    vi.stubEnv('VAPID_PUBLIC_KEY', publicKey);
    vi.stubEnv('VAPID_PRIVATE_KEY', privateKey);
  };

  it('NOT-01 sends it encrypted and signed with this environment’s key', async () => {
    withKeys();
    const sent = answer(201);
    expect(await push.send(browser, message)).toEqual({ kind: 'sent', ticketId: null });
    const [{ options, body }] = sent as [(typeof sent)[0]];
    expect(options.hostname).toBe('fcm.googleapis.com');
    expect((options.headers as Record<string, string>).Authorization).toMatch(/^vapid t=/);
    expect(Buffer.concat(body).toString('latin1')).not.toContain('Cash variance');
  });

  it('NOT-07 tells a browser that withdrew from a message to try again', async () => {
    withKeys();
    for (const status of [404, 410]) {
      answer(status);
      expect(await push.send(browser, message)).toEqual({ kind: 'gone' });
    }
    answer(500);
    await expect(push.send(browser, message)).rejects.toThrow('Web push: 500');
  });

  it('NOT-01 sends nothing without keys', async () => {
    vi.stubEnv('VAPID_PRIVATE_KEY', '');
    await expect(push.send(browser, message)).rejects.toThrow('The VAPID keys are not set');
  });
});
