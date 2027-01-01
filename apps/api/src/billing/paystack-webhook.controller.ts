import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { Public } from '../auth/decorators.js';
import { ProviderKeys } from '../providers/provider-keys.js';
import { BillingService } from './billing.service.js';
import { chargeOf, signedByPaystack } from './paystack.js';

/**
 * BIL-04: what Paystack tells us. Nobody is signed in: the signature over the raw bytes is the whole check, and it
 * comes before the body is read. An answer other than 200 makes Paystack send it again.
 */
@Controller('billing/paystack')
export class PaystackWebhookController {
  constructor(
    private readonly billing: BillingService,
    private readonly keys: ProviderKeys,
  ) {}

  @Post('webhook')
  @Public()
  @HttpCode(200)
  async receive(
    @Req() request: { rawBody?: Buffer },
    @Headers('paystack-signature') signature?: string,
    @Headers('x-paystack-signature') legacy?: string,
  ): Promise<{ received: true }> {
    const raw = request.rawBody;
    const mode =
      raw &&
      signedByPaystack(
        raw,
        { ...(signature ? { signature } : {}), ...(legacy ? { legacy } : {}) },
        new Date(),
        await this.keys.accepted(),
      );
    if (!mode) throw new UnauthorizedException({ code: 'BAD_SIGNATURE' });
    await this.keys.record('paystack', 'webhook');
    let event: { event?: unknown; data?: { id?: unknown } | null };
    try {
      event = JSON.parse(raw.toString('utf8')) as typeof event;
    } catch {
      throw new BadRequestException({ code: 'BAD_BODY' });
    }
    const charge = chargeOf(event?.data);
    const name = event?.event;
    const id = event?.data?.id;
    // Events about anything else (transfers, mandates, which we ask about ourselves) are taken and left.
    if (
      charge &&
      typeof name === 'string' &&
      name.startsWith('charge.') &&
      (typeof id === 'number' || typeof id === 'string')
    )
      await this.billing.handleEvent({ name, id: String(id), charge, mode });
    return { received: true };
  }
}
