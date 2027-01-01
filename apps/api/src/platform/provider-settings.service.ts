import { randomUUID } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  asc,
  isNull,
  platformAdmins,
  providerSettings,
  providerStatus,
  type ConsoleDatabase,
} from '@dip-ledger/db';
import type {
  EmailSettingsInput,
  PaystackSettingsInput,
  ProviderBackInput,
  ProviderSettings,
} from '@dip-ledger/contracts';
import { Paystack, PaystackRefused } from '../billing/paystack.js';
import type { ApiRequest } from '../common/http.js';
import { MailService, mailFailure } from '../mail/mail.service.js';
import { canSealKeys, sealKeys } from '../providers/key-box.js';
import {
  environmentMail,
  FORMER_FOR_MS,
  isProduction,
  mailSettings,
  modeOf,
  ProviderKeys,
  type MailSettings,
  type Mode,
  type Provider,
} from '../providers/provider-keys.js';
import { logAdmin, type PlatformAdmin } from './admin-log.js';
import { CONSOLE_DATABASE } from './console-database.js';
import { StepUp } from './step-up.js';

type NewRow = typeof providerSettings.$inferInsert;
/** What the console may read of a row: everything but the secret. */
const SHOWN = {
  seq: providerSettings.seq,
  provider: providerSettings.provider,
  source: providerSettings.source,
  mode: providerSettings.mode,
  details: providerSettings.details,
  secretLast4: providerSettings.secretLast4,
  createdByEmail: providerSettings.createdByEmail,
  createdAt: providerSettings.createdAt,
};
type Shown = Pick<typeof providerSettings.$inferSelect, keyof typeof SHOWN>;

const NAMES: Record<Provider, string> = {
  paystack: 'Payments (Paystack)',
  email: 'Email (ZeptoMail)',
};
const last4 = (secret: string) => secret.slice(-4);
const text = (value: Shown | undefined) => (value ? { mode: value.mode, ...value.details } : null);

/**
 * ADM-09, ADR 0032: a platform admin sets the Paystack and ZeptoMail settings. A change is confirmed with the password
 * and a code, then tried at the provider, and only then written and used; until that moment the old one works on.
 */
@Injectable()
export class ProviderSettingsService {
  private readonly logger = new Logger(ProviderSettingsService.name);

  constructor(
    @Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null,
    private readonly keys: ProviderKeys,
    private readonly paystack: Paystack,
    private readonly mail: MailService,
    private readonly stepUp: StepUp,
  ) {}

  async read(now = Date.now()): Promise<ProviderSettings> {
    const { rows, status } = await this.database!.tx(async (tx) => ({
      rows: await tx.select(SHOWN).from(providerSettings).orderBy(asc(providerSettings.seq)),
      status: await tx.select().from(providerStatus),
    }));
    const of = (provider: Provider) => rows.filter((row) => row.provider === provider);
    const last = (provider: Provider, event: string) =>
      status.find((row) => row.provider === provider && row.event === event);
    const time = (row: { at: Date } | undefined) => row?.at.toISOString() ?? null;
    const environment = { paystack: this.keys.environmentKeys(), email: environmentMail() };
    const inUse = (provider: Provider) => {
      const all = of(provider);
      const current = all.at(-1);
      const fromConsole = current?.source === 'console';
      const until = current ? current.createdAt.getTime() + FORMER_FOR_MS : 0;
      const former = all.at(-2);
      const back =
        former?.source === 'console'
          ? {
              source: 'console' as const,
              text: `set on ${DAY.format(former.createdAt)} by ${former.createdByEmail}, ends in ${former.secretLast4}`,
            }
          : environment[provider]
            ? { source: 'environment' as const, text: 'the settings on the server' }
            : null;
      return {
        row: fromConsole ? current : undefined,
        shown: {
          source: fromConsole
            ? ('console' as const)
            : environment[provider]
              ? ('environment' as const)
              : ('none' as const),
          set: current
            ? {
                at: current.createdAt.toISOString(),
                by: current.createdByEmail,
                secretLast4: current.secretLast4,
              }
            : null,
          before:
            current && back && now < until
              ? { ...back, until: new Date(until).toISOString() }
              : null,
        },
      };
    };
    const payments = inUse('paystack');
    const email = inUse('email');
    const details = email.row?.details;
    const failed = last('email', 'failed');
    return {
      changeable: this.keys.served && canSealKeys(),
      paystack: {
        ...payments.shown,
        mode: payments.row ? payments.row.mode : (environment.paystack?.mode ?? null),
        publicKey: payments.row?.details.publicKey ?? null,
        signingLast4: payments.row?.details.signingLast4 ?? null,
        webhookUrl: `${process.env.API_URL ?? ''}/billing/paystack/webhook`,
        lastWebhookAt: time(last('paystack', 'webhook')),
      },
      email: {
        ...email.shown,
        host: details?.host ?? null,
        port: details?.port ?? null,
        user: details?.user ?? null,
        senderName: details?.senderName ?? null,
        senderAddress: details?.senderAddress ?? null,
        replyTo: details?.replyTo ?? null,
        lastSentAt: time(last('email', 'sent')),
        lastFailure: failed ? { at: failed.at.toISOString(), text: failed.detail ?? '' } : null,
      },
    };
  }

  async setPaystack(
    request: ApiRequest,
    admin: PlatformAdmin,
    input: PaystackSettingsInput,
  ): Promise<void> {
    this.assertChangeable();
    const current = (await this.keys.rows('paystack', { fresh: true })).at(-1);
    const kept =
      current?.source === 'console'
        ? this.keys.secretsOf<{ secretKey: string; signingSecret?: string }>(current)
        : null;
    const secretKey = input.secretKey || kept?.secretKey;
    if (!secretKey) throw bad('SECRET_NEEDED', 'Enter the secret key.');
    const mode = modeOf(secretKey)!;
    if (!input.publicKey.startsWith(`pk_${mode}_`))
      throw bad('KEYS_DIFFER', 'One key is from test mode and the other is live.');
    const signingSecret =
      input.signingSecret || (current?.mode === mode ? kept?.signingSecret : undefined);
    await this.assertMode(mode, input.word);
    await this.stepUp.confirm(request, admin, input.confirm);
    await this.tryPaystack(secretKey);
    await this.write(admin, 'settings.paystack', {
      provider: 'paystack',
      source: 'console',
      mode,
      details: {
        publicKey: input.publicKey,
        ...(signingSecret ? { signingLast4: last4(signingSecret) } : {}),
      },
      secret: { secretKey, ...(signingSecret ? { signingSecret } : {}) },
      secretLast4: last4(secretKey),
    });
  }

  async setEmail(
    request: ApiRequest,
    admin: PlatformAdmin,
    { password, confirm, replyTo, ...rest }: EmailSettingsInput,
  ): Promise<void> {
    this.assertChangeable();
    const current = (await this.keys.rows('email', { fresh: true })).at(-1);
    const secret =
      password ||
      (current?.source === 'console'
        ? this.keys.secretsOf<{ password: string }>(current)?.password
        : undefined);
    if (!secret) throw bad('SECRET_NEEDED', 'Enter the password or token.');
    const details = { ...rest, ...(replyTo ? { replyTo } : {}) };
    await this.stepUp.confirm(request, admin, confirm);
    await this.tryMail(mailSettings('new', details, secret));
    await this.write(admin, 'settings.email', {
      provider: 'email',
      source: 'console',
      mode: null,
      details,
      secret: { password: secret },
      secretLast4: last4(secret),
    });
  }

  /** What was in use before the last change, for 7 days. It is tried at the provider first, like a new one. */
  async goBack(
    request: ApiRequest,
    admin: PlatformAdmin,
    provider: Provider,
    { word, confirm }: ProviderBackInput,
  ): Promise<void> {
    this.assertChangeable();
    const rows = await this.keys.rows(provider, { fresh: true });
    const current = rows.at(-1);
    if (!current || Date.now() >= current.createdAt.getTime() + FORMER_FOR_MS)
      throw nothingBefore();
    const former = rows.at(-2);
    const action = `settings.${provider}_back`;
    if (former?.source === 'console') {
      const secret = this.keys.secretsOf<{ secretKey?: string; password?: string }>(former);
      if (!secret) throw nothingBefore();
      if (former.mode) await this.assertMode(former.mode, word);
      await this.stepUp.confirm(request, admin, confirm);
      if (secret.secretKey) await this.tryPaystack(secret.secretKey);
      else await this.tryMail(mailSettings('new', former.details, secret.password!));
      await this.write(admin, action, {
        provider,
        source: 'console',
        mode: former.mode,
        details: former.details,
        secret,
        secretLast4: former.secretLast4,
      });
      return;
    }
    const keys = provider === 'paystack' ? this.keys.environmentKeys() : null;
    const smtp = provider === 'email' ? environmentMail() : null;
    if (!keys && !smtp) throw nothingBefore();
    if (keys) await this.assertMode(keys.mode, word);
    await this.stepUp.confirm(request, admin, confirm);
    if (keys) await this.tryPaystack(keys.secretKey);
    if (smtp) await this.tryMail(smtp);
    await this.write(admin, action, {
      provider,
      source: 'environment',
      mode: null,
      details: {},
      secret: null,
      secretLast4: null,
    });
  }

  /** "Check the connection", with the key in use. */
  async checkPaystack(): Promise<void> {
    const keys = await this.keys.paystack({ fresh: true });
    if (!keys) throw bad('NOT_SET_UP', 'There is no key to check yet.');
    await this.tryPaystack(keys.secretKey);
  }

  /** "Send me a test email": to the admin who asks, and to nobody else. */
  async testEmail(admin: PlatformAdmin): Promise<void> {
    try {
      await this.mail.deliver({
        to: admin.email,
        subject: 'Test email from the Dip Ledger console',
        text: 'Email from Dip Ledger works. You asked for this message on the Settings page of the console.',
      });
    } catch (error) {
      throw new BadGatewayException({ code: 'EMAIL_FAILED', message: mailFailure(error) });
    }
  }

  private assertChangeable(): void {
    if (!this.keys.served || !canSealKeys())
      throw new ConflictException({
        code: 'KEYS_NOT_SERVED',
        message:
          'This server cannot keep secrets yet. Set DATABASE_KEYS_URL and PROVIDER_KEYS_ENCRYPTION_KEY on it first.',
      });
  }

  /** ADR 0032: real payments only on production, and only when somebody means it. */
  private async assertMode(mode: Mode, word: string | undefined): Promise<void> {
    if (mode !== 'live') return;
    if (!isProduction())
      throw bad('LIVE_REFUSED', 'This is not the production server: it takes test keys only.');
    if ((await this.keys.paystack())?.mode !== 'live' && word?.trim() !== 'LIVE')
      throw bad('WORD_NEEDED', 'From here on payments are real. Type LIVE to go on.');
  }

  private async tryPaystack(secretKey: string): Promise<void> {
    try {
      await this.paystack.check(secretKey);
    } catch (error) {
      throw new BadGatewayException(
        error instanceof PaystackRefused
          ? {
              code: 'KEY_REFUSED',
              message: 'Paystack does not accept this key. Nothing was changed.',
            }
          : {
              code: 'NO_ANSWER',
              message: 'Paystack gave no answer. Nothing was changed. Try again.',
            },
      );
    }
  }

  private async tryMail(settings: MailSettings): Promise<void> {
    try {
      await this.mail.check(settings);
    } catch (error) {
      throw new BadGatewayException({
        code: 'MAIL_REFUSED',
        message: `${mailFailure(error)} Nothing was changed.`,
      });
    }
  }

  private async write(
    admin: PlatformAdmin,
    action: string,
    { secret, ...row }: Omit<NewRow, 'id' | 'createdBy' | 'createdByEmail'> & { secret: unknown },
  ): Promise<void> {
    const mailBefore = await this.keys.mail();
    const id = randomUUID();
    const admins = await this.database!.tx(async (tx) => {
      const before = (
        await tx.select(SHOWN).from(providerSettings).orderBy(asc(providerSettings.seq))
      )
        .filter((each) => each.provider === row.provider)
        .at(-1);
      await tx.insert(providerSettings).values({
        ...row,
        id,
        secretEncrypted: secret ? sealKeys(secret, id) : null,
        createdBy: admin.adminId,
        createdByEmail: admin.email,
      });
      await logAdmin(tx, admin, {
        action,
        entityType: 'provider_settings',
        entityId: id,
        before: before && { source: before.source, ...text(before), endsIn: before.secretLast4 },
        after: {
          source: row.source,
          ...(row.mode ? { mode: row.mode } : {}),
          ...row.details,
          ...(row.secretLast4 ? { endsIn: row.secretLast4 } : {}),
        },
      });
      return tx
        .select({ email: platformAdmins.email })
        .from(platformAdmins)
        .where(isNull(platformAdmins.deactivatedAt));
    });
    this.keys.forget();
    for (const { email } of admins)
      await this.tell(email, mailBefore, {
        to: email,
        subject: `${NAMES[row.provider]} settings were changed`,
        text:
          `${admin.email} changed the ${NAMES[row.provider]} settings of Dip Ledger on ${CLOCK.format(new Date())}.\n\n` +
          'If you did not expect this, sign in to the console, open Settings, and go back to the one before.',
      });
  }

  /** With the settings that worked before the change; with the new ones where the old no longer do. */
  private async tell(
    email: string,
    before: MailSettings | null,
    message: { to: string; subject: string; text: string },
  ): Promise<void> {
    try {
      await this.mail.deliver(message, before ?? undefined);
    } catch {
      await this.mail
        .deliver(message)
        .catch((error: unknown) =>
          this.logger.error(`An admin was not told of the change: ${mailFailure(error)}`),
        );
    }
  }
}

const bad = (code: string, message: string) => new BadRequestException({ code, message });
const nothingBefore = () =>
  new ConflictException({
    code: 'NOTHING_BEFORE',
    message: 'There is nothing to go back to. That is possible for 7 days after a change.',
  });
const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  dateStyle: 'medium',
  timeStyle: 'short',
});
