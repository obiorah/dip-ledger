import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';

// Sends email over SMTP: Mailpit locally, ZeptoMail's SMTP in staging and production (SMTP_URL).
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

@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly logger = new Logger(MailService.name);
  private readonly transport: Transporter;
  private readonly from: string;
  /** Every message handed to the transport, kept only when MAIL_CAPTURE=true (tests). */
  readonly sent: MailMessage[] = [];

  constructor() {
    const url = process.env.SMTP_URL;
    if (!url) throw new Error('SMTP_URL is not set. Add it to .env (see .env.example).');
    this.from = process.env.MAIL_FROM ?? 'Dip Ledger <no-reply@dipledger.com>';
    this.transport = nodemailer.createTransport(url);
  }

  /** Never fails the caller. */
  async send(message: MailMessage): Promise<void> {
    try {
      await this.deliver(message);
    } catch (error) {
      this.logger.error(`Email to ${message.to} failed: ${String(error)}`);
    }
  }

  /** Throws when the mail server does not take it. */
  async deliver(message: MailMessage): Promise<void> {
    if (!isDeliverable(message.to)) return;
    if (process.env.MAIL_CAPTURE === 'true') {
      this.sent.push(message);
      return;
    }
    await this.transport.sendMail({ from: this.from, ...message });
  }

  onModuleDestroy(): void {
    this.transport.close();
  }
}
