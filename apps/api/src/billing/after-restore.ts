import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq, platformSettings, type ConsoleDatabase } from '@dip-ledger/db';
import { formatNaira } from '@dip-ledger/domain';
import { CONSOLE_DATABASE } from '../platform/console-database.js';
import { ProviderKeys, type Mode } from '../providers/provider-keys.js';
import { BillingService } from './billing.service.js';
import { Paystack } from './paystack.js';
import { paymentsUnchecked, UNCHECKED_SINCE_KEY } from './platform-settings.js';

/** Payments are made a little before they are in our database, and clocks differ. */
const MARGIN_MS = 24 * 60 * 60 * 1000;

export interface PaymentsChecked {
  known: number;
  booked: number;
  /** Money was or may have been taken, and a person has to look at it. */
  unclear: string[];
}

/**
 * NFR-11, BIL-04: after a backup was put back, asks Paystack what was paid since, and books it. restore.sh runs it, and
 * the worker again for as long as it did not succeed; nobody is charged before (BillingService.run).
 */
@Injectable()
export class AfterRestore {
  private readonly logger = new Logger(AfterRestore.name);

  constructor(
    @Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null,
    private readonly keys: ProviderKeys,
    private readonly paystack: Paystack,
    private readonly billing: BillingService,
  ) {}

  /** Null when there is nothing to check. Throws while Paystack cannot be asked. */
  async run(now = new Date()): Promise<PaymentsChecked | null> {
    if (!this.database) return null;
    const unchecked = await this.database.tx(paymentsUnchecked);
    if (!unchecked) return null;
    const modes: Mode[] = [];
    for (const mode of ['test', 'live'] as const)
      if (await this.keys.paystackOf(mode)) modes.push(mode);
    // The keys may have been set after the moment that was put back.
    if (modes.length === 0)
      throw new Error('There is no Paystack key to ask with. Set it in the console.');
    const since = unchecked.since && new Date(unchecked.since.getTime() - MARGIN_MS);
    const result: PaymentsChecked = { known: 0, booked: 0, unclear: [] };
    for (const mode of modes)
      for (const charge of await this.paystack.listSince(mode, since)) {
        const outcome = await this.billing.takeIn({ ...charge, mode: charge.mode ?? mode }, now);
        if (outcome === 'known' || outcome === 'booked') result[outcome]++;
        if (outcome === 'unclear') {
          const line = `${charge.reference}: ₦${formatNaira(charge.amountKobo)}, ${charge.status}`;
          result.unclear.push(line);
          this.logger.error(`After the restore, look at this payment at Paystack: ${line}`);
        }
      }
    await this.database.tx((tx) =>
      tx
        .update(platformSettings)
        .set({ value: '', updatedAt: now })
        .where(eq(platformSettings.key, UNCHECKED_SINCE_KEY)),
    );
    this.logger.log(
      `After the restore: ${result.known} payments known, ${result.booked} booked, ${result.unclear.length} to look at`,
    );
    return result;
  }
}
