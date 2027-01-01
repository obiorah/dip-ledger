import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import {
  asc,
  createKeysDatabase,
  eq,
  providerSettings,
  providerStatus,
  sql,
  type ConsoleDatabase,
} from '@dip-ledger/db';
import { openKeys, sealKeys } from './key-box.js';

// ADM-09, ADR 0032: the only place that reads the Paystack and ZeptoMail secrets. They are read as app_keys, a role
// that reads nothing else. What is set in the console goes before the environment.

export type Provider = 'paystack' | 'email';
/** Paystack's two worlds. Nothing made in one is ever used in the other. */
export type Mode = 'test' | 'live';
type Row = typeof providerSettings.$inferSelect;

export interface PaystackKeys {
  mode: Mode;
  secretKey: string;
  signingSecrets: string[];
}
export interface MailSettings {
  /** The row it comes from, or "environment". */
  id: string;
  /** An SMTP address of the environment, or what nodemailer needs to connect. */
  smtp:
    | string
    | {
        host: string;
        port: number;
        secure: boolean;
        requireTLS: boolean;
        auth: { user: string; pass: string };
      };
  from: string | { name: string; address: string };
  replyTo?: string;
}

/** A former key still counts for what was sent before the change, and can be gone back to, for this long. */
export const FORMER_FOR_MS = 7 * 24 * 60 * 60 * 1000;
/** Every process sees a change within this time. */
const CACHE_MS = 20_000;

export const KEYS_DATABASE = Symbol('KEYS_DATABASE');
export const keysDatabaseFromEnv = (): ConsoleDatabase | null =>
  process.env.DATABASE_KEYS_URL ? createKeysDatabase(process.env.DATABASE_KEYS_URL) : null;

export const isProduction = () => process.env.APP_ENVIRONMENT === 'production';

/** sk_test_… or sk_live_…; null for anything else. */
export const modeOf = (secretKey: string): Mode | null =>
  (/^sk_(test|live)_\w+$/.exec(secretKey)?.[1] as Mode | undefined) ?? null;

interface Loaded {
  at: number;
  rows: Row[];
}

@Injectable()
export class ProviderKeys implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(ProviderKeys.name);
  private readonly loaded = new Map<Provider, Loaded>();
  private readonly told = new Set<string>();

  constructor(@Inject(KEYS_DATABASE) private readonly database: ConsoleDatabase | null) {}

  async onModuleInit(): Promise<void> {
    await this.database?.assertSafeRole();
  }
  async onApplicationShutdown(): Promise<void> {
    await this.database?.close();
  }

  /** Whether settings made in the console can be read here at all. */
  get served(): boolean {
    return this.database !== null;
  }

  /** The next question reads the table again. */
  forget(): void {
    this.loaded.clear();
  }

  /** The key in use; null without one, and then nothing can be paid by card. */
  async paystack(options?: { fresh: boolean }): Promise<PaystackKeys | null> {
    const last = (await this.rows('paystack', options)).at(-1);
    return last?.source === 'console' ? this.keysOf(last) : this.environmentKeys();
  }

  /** The latest key of one mode, for asking about what was started with it. */
  async paystackOf(mode: Mode): Promise<PaystackKeys | null> {
    const current = await this.paystack();
    if (current?.mode === mode) return current;
    const row = (await this.rows('paystack')).findLast((each) => each.mode === mode);
    if (row) return this.keysOf(row);
    const environment = this.environmentKeys();
    return environment?.mode === mode ? environment : null;
  }

  /** The keys a webhook may be signed with: the one in use, and any that was in use in the last 7 days. */
  async accepted(now = Date.now()): Promise<PaystackKeys[]> {
    const rows = await this.rows('paystack');
    const ended = (index: number) => rows[index + 1]?.createdAt.getTime() ?? Infinity;
    const recent = (index: number) => ended(index) > now - FORMER_FOR_MS;
    // -1 is the environment, which was in use until the first row.
    const keys = [
      ...(recent(-1) ? [this.environmentKeys()] : []),
      ...rows
        .filter((_, index) => recent(index))
        .map((row) => (row.source === 'console' ? this.keysOf(row) : this.environmentKeys())),
    ];
    return keys.filter((each) => each !== null);
  }

  async mail(): Promise<MailSettings | null> {
    const last = (await this.rows('email')).at(-1);
    // Without its secret nothing could be sent, sign-in codes included: what the environment says is better.
    return (last?.source === 'console' ? this.mailOf(last) : null) ?? environmentMail();
  }

  /** The secrets of a row, for a change that keeps them. Never for an answer to a browser. */
  secretsOf<T>(row: Row): T | null {
    try {
      return openKeys<T>(row.secretEncrypted!, row.id);
    } catch (error) {
      this.once(`${row.provider} settings ${row.id}: ${(error as Error).message}`);
      return null;
    }
  }

  rows(provider: Provider, { fresh } = { fresh: false }): Promise<Row[]> {
    const known = this.loaded.get(provider);
    if (known && !fresh && Date.now() - known.at < CACHE_MS) return Promise.resolve(known.rows);
    return this.read(provider, known);
  }

  private async read(provider: Provider, known: Loaded | undefined): Promise<Row[]> {
    if (!this.database) return [];
    try {
      const rows = await this.database.tx((tx) =>
        tx
          .select()
          .from(providerSettings)
          .where(eq(providerSettings.provider, provider))
          .orderBy(asc(providerSettings.seq)),
      );
      this.loaded.set(provider, { at: Date.now(), rows });
      return rows;
    } catch (error) {
      if (!known) throw error;
      this.logger.error(`Provider settings could not be read again: ${(error as Error).message}`);
      return known.rows;
    }
  }

  private keysOf(row: Row): PaystackKeys | null {
    const secret = this.secretsOf<{ secretKey: string; signingSecret?: string }>(row);
    return secret
      ? this.usable({
          mode: row.mode!,
          secretKey: secret.secretKey,
          signingSecrets: secret.signingSecret ? [secret.signingSecret] : [],
        })
      : null;
  }

  environmentKeys(): PaystackKeys | null {
    const secretKey = process.env.PAYSTACK_SECRET_KEY;
    if (!secretKey) return null;
    const mode = modeOf(secretKey);
    if (!mode) {
      this.once('PAYSTACK_SECRET_KEY is not a Paystack secret key (sk_test_… or sk_live_…).');
      return null;
    }
    const signingSecrets = (process.env.PAYSTACK_WEBHOOK_SECRETS ?? '')
      .split(/[\s,]+/)
      .filter(Boolean);
    return this.usable({ mode, secretKey, signingSecrets });
  }

  /** Also for a copy of production's database on another server: no live key charges anybody from there. */
  private usable(keys: PaystackKeys): PaystackKeys | null {
    if (keys.mode === 'live' && !isProduction()) {
      this.once('A live Paystack key is only used where APP_ENVIRONMENT is production.');
      return null;
    }
    return keys;
  }

  private mailOf(row: Row): MailSettings | null {
    const secret = this.secretsOf<{ password: string }>(row);
    return secret ? mailSettings(row.id, row.details, secret.password) : null;
  }

  /** Keeps when something last happened, for the settings page. Never fails what it is about. */
  async record(
    provider: Provider,
    event: 'webhook' | 'sent' | 'failed',
    detail: string | null = null,
  ): Promise<void> {
    const at = new Date();
    await this.database
      ?.tx((tx) =>
        tx
          .insert(providerStatus)
          .values({ provider, event, at, detail })
          .onConflictDoUpdate({
            target: [providerStatus.provider, providerStatus.event],
            set: { at, detail },
          }),
      )
      .catch((error: Error) => this.logger.warn(`Provider status: ${error.message}`));
  }

  private once(message: string): void {
    if (this.told.has(message)) return;
    this.told.add(message);
    this.logger.error(message);
  }
}

export function mailSettings(id: string, details: Row['details'], password: string): MailSettings {
  // A stand-in for tests and a local walk. Like PAYSTACK_URL it is set in the environment alone.
  const standIn = !isProduction() && process.env.ZEPTOMAIL_URL;
  const url = standIn ? new URL(standIn) : null;
  const port = url ? Number(url.port) : details.port!;
  return {
    id,
    smtp: {
      host: url ? url.hostname : details.host!,
      port,
      secure: !url && port === 465,
      requireTLS: !url && port !== 465,
      auth: { user: details.user!, pass: password },
    },
    from: { name: details.senderName!, address: details.senderAddress! },
    ...(details.replyTo ? { replyTo: details.replyTo } : {}),
  };
}

export function environmentMail(): MailSettings | null {
  return process.env.SMTP_URL
    ? {
        id: 'environment',
        smtp: process.env.SMTP_URL,
        from: process.env.MAIL_FROM ?? 'Dip Ledger <no-reply@dipledger.com>',
      }
    : null;
}

/** ADR 0032: writes every secret again with the first encryption key. Returns how many. */
export function resealKeys(database: ConsoleDatabase): Promise<number> {
  return database.tx(async (tx) => {
    const rows = await tx
      .select()
      .from(providerSettings)
      .where(sql`${providerSettings.secretEncrypted} IS NOT NULL`);
    for (const row of rows)
      await tx
        .update(providerSettings)
        .set({ secretEncrypted: sealKeys(openKeys(row.secretEncrypted!, row.id), row.id) })
        .where(eq(providerSettings.id, row.id));
    return rows.length;
  });
}
