import { Module } from '@nestjs/common';
import type { ConsoleDatabase } from '@dip-ledger/db';
import { authSettingsFromEnv } from '../auth/auth.config.js';
import { BillingModule } from '../billing/billing.module.js';
import { MailService } from '../mail/mail.service.js';
import {
  CONSOLE_DATABASE,
  ConsoleDatabaseLifecycle,
  consoleDatabaseFromEnv,
} from './console-database.js';
import { createPlatformAuth, PLATFORM_AUTH } from './platform-auth.js';
import { PlatformAuthController } from './platform-auth.controller.js';
import { PlatformReader } from './platform-reader.js';
import { PlatformSettingsService } from './platform-settings.service.js';
import { PlatformSettingsController, PlatformTenantsController } from './platform.controller.js';
import { TenantActionsService } from './tenant-actions.service.js';

/** ADM: the platform console's API, for apps/admin (ADR 0031). */
@Module({
  imports: [BillingModule],
  controllers: [PlatformAuthController, PlatformTenantsController, PlatformSettingsController],
  providers: [
    { provide: CONSOLE_DATABASE, useFactory: consoleDatabaseFromEnv },
    ConsoleDatabaseLifecycle,
    {
      provide: PLATFORM_AUTH,
      inject: [CONSOLE_DATABASE, MailService],
      useFactory: (database: ConsoleDatabase | null, mail: MailService) => {
        const adminUrl = process.env.ADMIN_URL;
        if (!database || !adminUrl) return null;
        return createPlatformAuth({ ...authSettingsFromEnv(), adminUrl }, database, mail);
      },
    },
    PlatformReader,
    PlatformSettingsService,
    TenantActionsService,
  ],
})
export class PlatformModule {}
