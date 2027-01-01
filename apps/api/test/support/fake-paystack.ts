import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// A stand-in for Paystack (ADR 0030): the endpoints src/billing/paystack.ts calls, with the fields and answers
// Paystack's documentation gives, and its signed webhooks. Used by the tests and, started with
// `pnpm --filter api paystack:fake`, on a local stack. It moves no money and knows no real card.

export const FAKE_SECRET_KEY = 'sk_test_fake_for_local_tests';
export const FAKE_WEBHOOK_SECRET = 'whsec_fake_for_local_tests';

interface Transaction {
  id: number;
  reference: string;
  amount: number;
  currency: string;
  email: string;
  status: string;
  channel: string;
  gateway_response: string;
  callbackUrl: string;
  mode: 'test' | 'live';
  metadata: unknown;
  createdAt: string;
  authorization: Record<string, unknown>;
}

/** What the next charge of a saved authorisation does. */
export type NextCharge =
  | 'success'
  | 'failed'
  | 'processing'
  /** It goes through, but the answer is lost on the way. */
  | 'lost_after'
  /** The request never arrives. */
  | 'lost_before'
  /** Paystack takes another amount than was asked. */
  | 'wrong_amount';

export class FakePaystack {
  readonly transactions = new Map<string, Transaction>();
  readonly mandates = new Map<string, { email: string; active: boolean }>();
  readonly deactivated: string[] = [];
  /** Every charge of a saved authorisation that arrived, in order. */
  readonly charges: { reference: string; amount: number; code: string; email: string }[] = [];
  /** The secret keys it knows. Each mode sees only its own transactions. */
  readonly secretKeys = new Map<string, 'test' | 'live'>([[FAKE_SECRET_KEY, 'test']]);
  nextCharge: NextCharge = 'success';
  /** Waited before answering a charge, for tests of two workers at once. */
  chargeDelayMs = 0;
  /** Asked for the list of payments, it has no answer. */
  listFails = false;
  /** Where webhooks go; none are sent while it is null. */
  webhookUrl: string | null = null;
  url = '';
  private ids = 1000;
  private readonly server = createServer((request, response) => {
    this.handle(request, response).catch((error: unknown) => {
      response.writeHead(500).end(String(error));
    });
  });

  async start(port = 0): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  stop(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  /** The customer pays on the page, or is refused there. */
  finish(reference: string, status: 'success' | 'failed', change: Partial<Transaction> = {}) {
    const transaction = this.transactions.get(reference);
    if (!transaction) throw new Error(`No transaction ${reference}`);
    Object.assign(transaction, {
      status,
      gateway_response: status === 'success' ? 'Successful' : 'Insufficient funds',
      ...change,
    });
    return transaction;
  }

  event(name: string, reference: string): { event: string; data: Record<string, unknown> } {
    return { event: name, data: this.dataOf(this.transactions.get(reference)!) };
  }

  /** The headers Paystack sends with a body: see signedByPaystack. */
  static sign(body: string, secret = FAKE_WEBHOOK_SECRET, at = Date.now()): Record<string, string> {
    const t = Math.floor(at / 1000);
    const signature = createHmac('sha512', secret).update(`${t}.${body}`).digest('hex');
    return {
      'content-type': 'application/json',
      'paystack-signature': `t=${t},v1=whk_fake01:${signature}`,
    };
  }

  async send(name: string, reference: string): Promise<void> {
    if (!this.webhookUrl) return;
    const body = JSON.stringify(this.event(name, reference));
    await fetch(this.webhookUrl, { method: 'POST', headers: FakePaystack.sign(body), body });
  }

  private dataOf(each: Transaction): Record<string, unknown> {
    return {
      id: each.id,
      status: each.status,
      domain: each.mode,
      reference: each.reference,
      amount: each.amount,
      currency: each.currency,
      channel: each.channel,
      gateway_response: each.gateway_response,
      paid_at: each.status === 'success' ? each.createdAt : null,
      customer: { email: each.email },
      authorization: each.status === 'success' ? each.authorization : {},
      metadata: each.metadata,
      created_at: each.createdAt,
    };
  }

  private make(
    reference: string,
    body: Record<string, unknown>,
    change: Partial<Transaction> & Pick<Transaction, 'mode'>,
  ) {
    const made: Transaction = {
      id: ++this.ids,
      reference,
      amount: Number(body.amount),
      currency: String(body.currency),
      email: String(body.email),
      status: 'abandoned',
      channel: 'card',
      gateway_response: 'The transaction was not completed',
      callbackUrl: String(body.callback_url ?? ''),
      // Sent as text; it comes back as an object.
      metadata: body.metadata ? (JSON.parse(String(body.metadata)) as unknown) : null,
      createdAt: new Date().toISOString(),
      authorization: {
        authorization_code: `AUTH_${randomUUID().slice(0, 10)}`,
        reusable: true,
        channel: 'card',
        brand: 'visa',
        last4: '4081',
        exp_month: '12',
        exp_year: '2030',
        bank: 'TEST BANK',
      },
      ...change,
    };
    this.transactions.set(reference, made);
    return made;
  }

  /** Newest first, in pages, as Paystack does. */
  private list(query: URLSearchParams, mode: 'test' | 'live'): [number, unknown] {
    if (this.listFails) return [503, { status: false, message: 'Try again later' }];
    const perPage = Number(query.get('perPage') ?? 50);
    const from = query.get('from');
    const all = [...this.transactions.values()]
      .filter((each) => each.mode === mode && (!from || each.createdAt >= from))
      .reverse();
    const start = (Number(query.get('page') ?? 1) - 1) * perPage;
    return [
      200,
      {
        status: true,
        message: 'Transactions retrieved',
        data: all.slice(start, start + perPage).map((each) => this.dataOf(each)),
        meta: { total: all.length, perPage, page: start / perPage + 1 },
      },
    ];
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://fake');
    let raw = '';
    for await (const chunk of request) raw += String(chunk);
    const answer = (status: number, body: unknown) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

    // The page a customer pays on, for a walk in a browser.
    const page = /^\/pay\/(transaction|mandate)\/([^/]+)(?:\/(success|failed))?$/.exec(
      url.pathname,
    );
    if (page) return this.page(page, request.method === 'POST', response);

    const mode = this.secretKeys.get((request.headers.authorization ?? '').replace('Bearer ', ''));
    if (!mode) return void answer(401, { status: false, message: 'Invalid key' });
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const route = `${request.method} ${url.pathname}`;

    if (route === 'GET /transaction') return void answer(...this.list(url.searchParams, mode));
    if (route === 'POST /transaction/initialize') {
      const reference = String(body.reference);
      if (this.transactions.has(reference))
        return void answer(400, { status: false, message: 'Duplicate Transaction Reference' });
      this.make(reference, body, { mode });
      return void answer(200, {
        status: true,
        message: 'Authorization URL created',
        data: {
          authorization_url: `${this.url}/pay/transaction/${reference}`,
          access_code: 'fake',
          reference,
        },
      });
    }
    if (route === 'POST /transaction/charge_authorization') {
      const reference = String(body.reference);
      const how = this.nextCharge;
      if (how === 'lost_before') return void request.socket.destroy();
      if (this.transactions.has(reference))
        return void answer(400, { status: false, message: 'Duplicate Transaction Reference' });
      const code = String(body.authorization_code);
      this.charges.push({
        reference,
        amount: Number(body.amount),
        code,
        email: String(body.email),
      });
      const status = how === 'failed' ? 'failed' : how === 'processing' ? 'processing' : 'success';
      const made = this.make(reference, body, { status, mode });
      made.authorization.authorization_code = code;
      made.gateway_response = status === 'failed' ? 'Insufficient funds' : 'Approved';
      if (how === 'wrong_amount') made.amount -= 100;
      if (this.chargeDelayMs) await new Promise((r) => setTimeout(r, this.chargeDelayMs));
      if (how === 'lost_after') return void request.socket.destroy();
      return void answer(200, {
        status: true,
        message: 'Charge attempted',
        data: this.dataOf(made),
      });
    }
    const verify = /^GET \/transaction\/verify\/(.+)$/.exec(route);
    if (verify) {
      const found = this.transactions.get(decodeURIComponent(verify[1]!));
      if (found?.mode !== mode)
        return void answer(400, {
          status: false,
          message: 'Transaction reference not found.',
          code: 'transaction_not_found',
        });
      return void answer(200, {
        status: true,
        message: 'Verification successful',
        data: this.dataOf(found),
      });
    }
    if (route === 'POST /customer/authorization/initialize') {
      const reference = `mandate_${randomUUID().slice(0, 12)}`;
      this.mandates.set(reference, { email: String(body.email), active: false });
      return void answer(200, {
        status: true,
        message: 'Authorization initialized',
        data: { redirect_url: `${this.url}/pay/mandate/${reference}`, access_code: 'x', reference },
      });
    }
    const mandate = /^GET \/customer\/authorization\/verify\/(.+)$/.exec(route);
    if (mandate) {
      const found = this.mandates.get(mandate[1]!);
      if (!found) return void answer(404, { status: false, message: 'Not found' });
      return void answer(200, {
        status: true,
        message: 'Authorization retrieved successfully',
        data: {
          authorization_code: `AUTH_${mandate[1]}`,
          channel: 'direct_debit',
          bank: 'TEST BANK',
          active: found.active,
          customer: { email: found.email },
        },
      });
    }
    if (route === 'POST /customer/authorization/deactivate') {
      this.deactivated.push(String(body.authorization_code));
      return void answer(200, { status: true, message: 'Authorization has been deactivated' });
    }
    answer(404, { status: false, message: 'Not in the fake' });
  }

  private async page(match: RegExpExecArray, post: boolean, response: ServerResponse) {
    const [, kind, reference, result] = match;
    const transaction = this.transactions.get(reference!);
    if (!post || !result) {
      const button = (to: string, label: string) =>
        `<form method="post" action="/pay/${kind}/${reference}/${to}"><button>${label}</button></form>`;
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(
        `<!doctype html><title>Fake Paystack</title><h1>Fake Paystack</h1><p>${
          transaction ? `${transaction.currency} ${transaction.amount / 100}` : 'Direct debit'
        }</p>${button('success', 'Pay')}${button('failed', 'Refuse')}`,
      );
      return;
    }
    if (transaction) {
      this.finish(reference!, result as 'success' | 'failed');
      if (result === 'success') await this.send('charge.success', reference!);
    } else if (result === 'success') this.mandates.get(reference!)!.active = true;
    const back = new URL(transaction?.callbackUrl ?? process.env.APP_URL ?? this.url);
    back.searchParams.set('reference', reference!);
    response.writeHead(303, { location: back.toString() }).end();
  }
}
