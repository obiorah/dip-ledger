import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ProviderKeys, type Mode, type PaystackKeys } from '../providers/provider-keys.js';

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
  /** Paystack's `domain`: whether it is real money. Null where it does not say. */
  mode: Mode | null;
  status: ChargeStatus;
  amountKobo: bigint;
  currency: string;
  channel: string | null;
  /** Paystack's reason, for a failed one. */
  message: string | null;
  email: string | null;
  authorization: SavedAuthorization | null;
  /** What we sent along with it (charge-note.ts), still sealed. */
  note: string | null;
  /** When it was paid, or else made. */
  at: Date | null;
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

/** The metadata we send: Paystack takes it as text and gives it back as text or as an object. */
const NOTE = 'dip_ledger';
const withNote = (note: string) => JSON.stringify({ [NOTE]: note });
function noteOf(metadata: unknown): string | null {
  if (typeof metadata !== 'string') return text(object(metadata)[NOTE]);
  try {
    return text(object(JSON.parse(metadata))[NOTE]);
  } catch {
    return null;
  }
}
function momentOf(...values: unknown[]): Date | null {
  const first = values.find(
    (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value)),
  );
  return first ? new Date(first as string) : null;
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
    mode: data.domain === 'test' || data.domain === 'live' ? data.domain : null,
    status,
    amountKobo: BigInt(amount),
    currency: text(data.currency) ?? '',
    channel: text(data.channel),
    message: text(data.gateway_response) ?? text(data.message),
    email: text(object(data.customer).email),
    authorization: authorizationOf(data.authorization),
    note: noteOf(data.metadata),
    at: momentOf(data.paid_at, data.paidAt, data.created_at, data.createdAt),
  };
}

@Injectable()
export class Paystack {
  constructor(private readonly keys: ProviderKeys) {}

  /**
   * ADR 0032: the mode of the key in use. Null until there is one: nothing can be paid, and nobody is charged.
   * Everything below says which mode it is for, and is asked with the key of that mode.
   */
  async mode(options?: { fresh: boolean }): Promise<Mode | null> {
    return (await this.keys.paystack(options))?.mode ?? null;
  }

  /** ADM-09: whether Paystack knows a key. It reads one line of our own transactions, and changes nothing. */
  async check(secretKey: string): Promise<void> {
    await this.ask(secretKey, 'GET', '/transaction?perPage=1');
  }

  /** Starts a payment on Paystack's page, where the customer types the card: it never reaches our server. */
  async checkout(input: {
    mode: Mode;
    email: string;
    amountKobo: bigint;
    reference: string;
    callbackUrl: string;
    note: string;
  }): Promise<string> {
    const { body } = await this.call(input.mode, 'POST', '/transaction/initialize', {
      email: input.email,
      amount: whole(input.amountKobo),
      currency: 'NGN',
      reference: input.reference,
      callback_url: input.callbackUrl,
      channels: ['card'],
      metadata: withNote(input.note),
    });
    const url = text(object(body.data).authorization_url);
    if (!url) throw new PaystackUnclear('Paystack gave no page to pay on');
    return url;
  }

  /** Charges a saved card or bank account. A direct debit answers "processing" first. */
  async charge(input: {
    mode: Mode;
    email: string;
    amountKobo: bigint;
    reference: string;
    code: string;
    note: string;
  }): Promise<Charge> {
    const { body } = await this.call(input.mode, 'POST', '/transaction/charge_authorization', {
      email: input.email,
      amount: whole(input.amountKobo),
      currency: 'NGN',
      reference: input.reference,
      authorization_code: input.code,
      metadata: withNote(input.note),
    });
    const charge = chargeOf(body.data);
    if (!charge) throw new PaystackUnclear('Paystack gave an answer we cannot read');
    return charge;
  }

  /** What became of a payment. Null when Paystack never got it. */
  async verify(mode: Mode, reference: string): Promise<Charge | null> {
    const { body, missing } = await this.call(
      mode,
      'GET',
      `/transaction/verify/${encodeURIComponent(reference)}`,
    );
    if (missing) return null;
    const charge = chargeOf(body.data);
    if (!charge) throw new PaystackUnclear('Paystack gave an answer we cannot read');
    return charge;
  }

  /** NFR-11: every payment made since a moment, oldest first; all there are without one. */
  async listSince(mode: Mode, since: Date | null): Promise<Charge[]> {
    const found = new Map<string, Charge>();
    for (let page = 1; ; page++) {
      const query = new URLSearchParams({ perPage: '100', page: String(page) });
      if (since) query.set('from', since.toISOString());
      const { body } = await this.call(mode, 'GET', `/transaction?${query.toString()}`);
      if (!Array.isArray(body.data)) throw new PaystackUnclear('Paystack gave no list');
      const before = found.size;
      for (const each of body.data) {
        const charge = chargeOf(each);
        if (charge) found.set(charge.reference, charge);
      }
      // A page may be shorter than asked. The end is a page that is empty, or has nothing new.
      if (body.data.length === 0 || found.size === before) break;
    }
    return [...found.values()].sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  }

  /** Starts a direct debit mandate, which the customer approves at their bank. */
  async startMandate(input: {
    mode: Mode;
    email: string;
    callbackUrl: string;
  }): Promise<{ url: string; reference: string }> {
    const { body } = await this.call(input.mode, 'POST', '/customer/authorization/initialize', {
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

  async mandate(mode: Mode, reference: string): Promise<Mandate> {
    const { body, missing } = await this.call(
      mode,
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

  async deactivate(mode: Mode, code: string): Promise<void> {
    await this.call(mode, 'POST', '/customer/authorization/deactivate', {
      authorization_code: code,
    });
  }

  private async call(
    mode: Mode,
    method: 'GET' | 'POST',
    path: string,
    payload?: Json,
  ): Promise<{ body: Json; missing: boolean }> {
    const keys = await this.keys.paystackOf(mode);
    // Not a refusal by Paystack: what is under way stays so until there is a key to ask with.
    if (!keys) throw new PaystackUnclear(`There is no ${mode} key to ask Paystack with`);
    return this.ask(keys.secretKey, method, path, payload);
  }

  private async ask(
    key: string,
    method: 'GET' | 'POST',
    path: string,
    payload?: Json,
  ): Promise<{ body: Json; missing: boolean }> {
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
 * BIL-04: whether Paystack sent this, checked on the raw bytes, and with the keys of which mode; null when it did not.
 * `Paystack-Signature` is `t=<seconds>` and one or more `v1=<key id>:<HMAC-SHA512 of "t.body">`, keyed with a webhook
 * signing secret. `X-Paystack-Signature`, keyed with the secret key and without a time, is the old one: it counts only
 * for a key that was set without a signing secret. `accepted` holds former keys too while they still count (ADR 0032).
 */
export function signedByPaystack(
  raw: Buffer,
  headers: { signature?: string; legacy?: string },
  now: Date,
  accepted: readonly PaystackKeys[],
): Mode | null {
  const parts = (headers.signature ?? '').split(',').map((part) => part.trim());
  const t = parts.find((part) => part.startsWith('t='))?.slice(2) ?? '';
  const timely =
    /^\d{1,12}$/.test(t) && Math.abs(now.getTime() / 1000 - Number(t)) <= MAX_AGE_SECONDS;
  const signed = Buffer.concat([Buffer.from(`${t}.`), raw]);
  const given = parts
    .filter((part) => part.startsWith('v1='))
    .map((part) => part.slice(part.lastIndexOf(':') + 1));
  const right = ({ signingSecrets, secretKey }: PaystackKeys) =>
    signingSecrets.length > 0
      ? timely &&
        signingSecrets.some((secret) => given.some((each) => matches(signed, secret, each)))
      : !!headers.legacy && matches(raw, secretKey, headers.legacy);
  return accepted.find(right)?.mode ?? null;
}

function matches(body: Buffer, secret: string, hex: string): boolean {
  if (!/^[0-9a-f]{128}$/.test(hex)) return false;
  return timingSafeEqual(
    createHmac('sha512', secret).update(body).digest(),
    Buffer.from(hex, 'hex'),
  );
}
