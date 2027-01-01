import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';

// BIL-02, BIL-04: the one place that talks to Paystack, with the platform's own account and for Dip Ledger's
// subscriptions only (hard rule 7). Nothing here logs a request or an answer: they hold authorisation codes.
// Field by field, with the pages they come from: docs/adr/0030-saved-authorisations-charged-by-us.md.

export type ChargeStatus =
  | 'success'
  | 'failed'
  | 'reversed'
  /** The customer has not finished on Paystack's page; they still may. */
  | 'abandoned'
  /** Anything else: Paystack is still working on it. */
  | 'processing';

export interface SavedAuthorization {
  code: string;
  reusable: boolean;
  channel: string;
  brand: string | null;
  last4: string | null;
  expMonth: string | null;
  expYear: string | null;
  bank: string | null;
}

export interface Charge {
  reference: string;
  status: ChargeStatus;
  amountKobo: bigint;
  currency: string;
  channel: string | null;
  /** Paystack's reason, for a failed one. */
  message: string | null;
  email: string | null;
  authorization: SavedAuthorization | null;
}

export type Mandate =
  { status: 'pending' | 'failed' } | { status: 'active'; authorization: SavedAuthorization };

/** Paystack said no: nothing was charged by this call. */
export class PaystackRefused extends Error {}
/** No answer, or one we can't read: the charge may or may not have happened. Look it up before anything else. */
export class PaystackUnclear extends Error {}

const TIMEOUT_MS = 20_000;

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

function authorizationOf(value: unknown): SavedAuthorization | null {
  const from = object(value);
  const code = text(from.authorization_code);
  if (!code) return null;
  return {
    code,
    reusable: from.reusable === true,
    channel: text(from.channel) ?? 'card',
    brand: text(from.brand),
    last4: text(from.last4),
    expMonth: text(from.exp_month),
    expYear: text(from.exp_year),
    bank: text(from.bank),
  };
}

/** The `data` of a verified transaction, a charge or a webhook event. Null when it is not one we can read. */
export function chargeOf(value: unknown): Charge | null {
  const data = object(value);
  const reference = text(data.reference);
  const amount = data.amount;
  if (!reference || typeof amount !== 'number' || !Number.isSafeInteger(amount)) return null;
  const given = text(data.status) ?? '';
  const status = ['success', 'failed', 'reversed', 'abandoned'].includes(given)
    ? (given as ChargeStatus)
    : 'processing';
  return {
    reference,
    status,
    amountKobo: BigInt(amount),
    currency: text(data.currency) ?? '',
    channel: text(data.channel),
    message: text(data.gateway_response) ?? text(data.message),
    email: text(object(data.customer).email),
    authorization: authorizationOf(data.authorization),
  };
}

@Injectable()
export class Paystack {
  /** False until the platform's key is set: nothing can be paid, and nobody is charged. */
  get ready(): boolean {
    return !!process.env.PAYSTACK_SECRET_KEY;
  }

  /** Starts a payment on Paystack's page, where the customer types the card: it never reaches our server. */
  async checkout(input: {
    email: string;
    amountKobo: bigint;
    reference: string;
    callbackUrl: string;
  }): Promise<string> {
    const { body } = await this.call('POST', '/transaction/initialize', {
      email: input.email,
      amount: whole(input.amountKobo),
      currency: 'NGN',
      reference: input.reference,
      callback_url: input.callbackUrl,
      channels: ['card'],
    });
    const url = text(object(body.data).authorization_url);
    if (!url) throw new PaystackUnclear('Paystack gave no page to pay on');
    return url;
  }

  /** Charges a saved card or bank account. A direct debit answers "processing" first. */
  async charge(input: {
    email: string;
    amountKobo: bigint;
    reference: string;
    code: string;
  }): Promise<Charge> {
    const { body } = await this.call('POST', '/transaction/charge_authorization', {
      email: input.email,
      amount: whole(input.amountKobo),
      currency: 'NGN',
      reference: input.reference,
      authorization_code: input.code,
    });
    const charge = chargeOf(body.data);
    if (!charge) throw new PaystackUnclear('Paystack gave an answer we cannot read');
    return charge;
  }

  /** What became of a payment. Null when Paystack never got it. */
  async verify(reference: string): Promise<Charge | null> {
    const { body, missing } = await this.call(
      'GET',
      `/transaction/verify/${encodeURIComponent(reference)}`,
    );
    if (missing) return null;
    const charge = chargeOf(body.data);
    if (!charge) throw new PaystackUnclear('Paystack gave an answer we cannot read');
    return charge;
  }

  /** Starts a direct debit mandate, which the customer approves at their bank. */
  async startMandate(input: {
    email: string;
    callbackUrl: string;
  }): Promise<{ url: string; reference: string }> {
    const { body } = await this.call('POST', '/customer/authorization/initialize', {
      email: input.email,
      channel: 'direct_debit',
      callback_url: input.callbackUrl,
    });
    const data = object(body.data);
    const url = text(data.redirect_url);
    const reference = text(data.reference);
    if (!url || !reference) throw new PaystackUnclear('Paystack gave no page to approve on');
    return { url, reference };
  }

  async mandate(reference: string): Promise<Mandate> {
    const { body, missing } = await this.call(
      'GET',
      `/customer/authorization/verify/${encodeURIComponent(reference)}`,
    );
    if (missing) return { status: 'pending' };
    const data = object(body.data);
    const authorization = authorizationOf(data);
    // "created" is not yet "active": only an active one can be charged.
    if (data.active === true && authorization)
      return { status: 'active', authorization: { ...authorization, channel: 'direct_debit' } };
    return { status: data.status === 'failed' ? 'failed' : 'pending' };
  }

  async deactivate(code: string): Promise<void> {
    await this.call('POST', '/customer/authorization/deactivate', { authorization_code: code });
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    payload?: Json,
  ): Promise<{ body: Json; missing: boolean }> {
    const key = process.env.PAYSTACK_SECRET_KEY;
    if (!key) throw new PaystackRefused('PAYSTACK_SECRET_KEY is not set');
    const base = process.env.PAYSTACK_URL || 'https://api.paystack.co';
    let response: Response;
    let body: Json;
    try {
      response = await fetch(new URL(path, base), {
        method,
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
      body = object(await response.json());
    } catch (error) {
      throw new PaystackUnclear(`No answer from Paystack (${(error as Error).name})`);
    }
    if (response.ok && body.status === true) return { body, missing: false };
    const message = text(body.message) ?? `Paystack answered ${response.status}`;
    // A reference it never got: 404, or 400 with this code.
    if (method === 'GET' && (response.status === 404 || body.code === 'transaction_not_found'))
      return { body, missing: true };
    if (response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status))
      throw new PaystackRefused(message);
    throw new PaystackUnclear(message);
  }
}

/** Kobo as the JSON number Paystack asks for. */
function whole(amount: bigint): number {
  const value = Number(amount);
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError('Not an amount to charge');
  return value;
}

const MAX_AGE_SECONDS = 300;

/**
 * BIL-04: whether Paystack sent this, checked on the raw bytes. `Paystack-Signature` is `t=<seconds>` and one or
 * more `v1=<key id>:<HMAC-SHA512 of "t.body">`, keyed with a webhook signing secret (two while it is rotated).
 * `X-Paystack-Signature`, keyed with the secret key and without a time, is the old one: it only counts when the
 * new header is absent and no signing secret is set here.
 */
export function signedByPaystack(
  raw: Buffer,
  headers: { signature?: string; legacy?: string },
  now: Date,
): boolean {
  const secrets = (process.env.PAYSTACK_WEBHOOK_SECRETS ?? '').split(/[\s,]+/).filter(Boolean);
  if (secrets.length > 0) {
    const parts = (headers.signature ?? '').split(',').map((part) => part.trim());
    const t = parts.find((part) => part.startsWith('t='))?.slice(2) ?? '';
    if (!/^\d{1,12}$/.test(t)) return false;
    if (Math.abs(now.getTime() / 1000 - Number(t)) > MAX_AGE_SECONDS) return false;
    const signed = Buffer.concat([Buffer.from(`${t}.`), raw]);
    const given = parts
      .filter((part) => part.startsWith('v1='))
      .map((part) => part.slice(part.lastIndexOf(':') + 1));
    return secrets.some((secret) => given.some((each) => matches(signed, secret, each)));
  }
  const key = process.env.PAYSTACK_SECRET_KEY;
  return !!key && !headers.signature && !!headers.legacy && matches(raw, key, headers.legacy);
}

function matches(body: Buffer, secret: string, hex: string): boolean {
  if (!/^[0-9a-f]{128}$/.test(hex)) return false;
  return timingSafeEqual(
    createHmac('sha512', secret).update(body).digest(),
    Buffer.from(hex, 'hex'),
  );
}
