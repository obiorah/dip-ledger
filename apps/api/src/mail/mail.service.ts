import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { ProviderKeys, type MailSettings } from '../providers/provider-keys.js';

// Sends email over SMTP: ZeptoMail as set in the platform console (ADM-09, ADR 0032), else SMTP_URL (Mailpit locally).
// Notifications go through a job with retries (DeliveryService). A sign-in code or an invitation is sent
// within the request: a failure is logged, and the person asks for another.

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** INV-02: a purchase order goes with its PDF. */
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

/** Staff without email get an address on this reserved domain; nothing is ever sent to it. */
export const NO_EMAIL_DOMAIN = 'no-email.dipledger.invalid';

export function isDeliverable(address: string): boolean {
  return !address.toLowerCase().endsWith('.invalid');
}

/** What went wrong, in words that hold no address, name or password. */
export function mailFailure(error: unknown): string {
  const { code, responseCode } = error as { code?: string; responseCode?: number };
  const answer = responseCode ? ` (${responseCode})` : '';
  if (code === 'EAUTH') return `The mail server refused the user name or the password${answer}.`;
  if (code === 'EENVELOPE') return `The mail server refused the sender or the recipient${answer}.`;
  if (code === 'EMESSAGE') return `The mail server refused the message${answer}.`;
  return `The mail server could not be reached${answer}.`;
}

@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly logger = new Logger(MailService.name);
  private open: { id: string; transport: Transporter } | null = null;
  /** Every message handed to the transport, kept only when MAIL_CAPTURE=true (tests). */
  readonly sent: MailMessage[] = [];
  /** With which settings each of them went. */
  readonly sentWith: string[] = [];

  constructor(private readonly keys: ProviderKeys) {
    if (!process.env.SMTP_URL && !keys.served)
      throw new Error('SMTP_URL is not set. Add it to .env (see .env.example).');
  }

  /** Never fails the caller. */
  async send(message: MailMessage): Promise<void> {
    try {
      await this.deliver(message);
    } catch (error) {
      this.logger.error(`Email to ${message.to} failed: ${String(error)}`);
    }
  }

  /** Throws when the mail server does not take it. `settings`: other ones than those in use. */
  async deliver(message: MailMessage, settings?: MailSettings): Promise<void> {
    if (!isDeliverable(message.to)) return;
    const using = settings ?? (await this.keys.mail());
    if (!using) throw new Error('No mail server is set, in the console or in SMTP_URL.');
    if (process.env.MAIL_CAPTURE === 'true') {
      this.sent.push(message);
      this.sentWith.push(using.id);
    } else
      try {
        const transport = settings ? connect(settings) : this.inUse(using);
        await transport
          .sendMail({
            from: using.from,
            ...(using.replyTo ? { replyTo: using.replyTo } : {}),
            ...message,
          })
          .finally(() => settings && transport.close());
      } catch (error) {
        await this.keys.record('email', 'failed', mailFailure(error));
        throw error;
      }
    await this.keys.record('email', 'sent');
  }

  /** ADM-09: whether a mail server answers and takes the user name and password. Sends nothing. */
  async check(settings: MailSettings): Promise<void> {
    const transport = connect(settings);
    try {
      await transport.verify();
    } finally {
      transport.close();
    }
  }

  private inUse(settings: MailSettings): Transporter {
    if (this.open?.id !== settings.id) {
      this.open?.transport.close();
      this.open = { id: settings.id, transport: connect(settings) };
    }
    return this.open.transport;
  }

  onModuleDestroy(): void {
    this.open?.transport.close();
  }
}

const connect = ({ smtp }: MailSettings): Transporter =>
  typeof smtp === 'string'
    ? nodemailer.createTransport(smtp)
    : nodemailer.createTransport({
        ...smtp,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      });
