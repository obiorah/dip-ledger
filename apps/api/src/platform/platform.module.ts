import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { PlatformAddonsController } from './addons.controller.js';
import { PlatformAddonsService } from './addons.service.js';
import {
  AnnouncementsController,
  PlatformAnnouncementsController,
} from './announcements.controller.js';
import { AnnouncementsService } from './announcements.service.js';
import { MetricsService } from './metrics.service.js';
import { PlansController } from './plans.controller.js';
import { PlansService } from './plans.service.js';
import { PlatformAuthController } from './platform-auth.controller.js';
import { ContactExportService } from './contact-export.service.js';
import { PlatformReader } from './platform-reader.js';
import { PlatformSettingsService } from './platform-settings.service.js';
import {
  PlatformSettingsController,
  PlatformTenantsController,
  ProviderSettingsController,
} from './platform.controller.js';
import { PrivacyRequestsController } from './privacy-requests.controller.js';
import { PrivacyRequestsService } from './privacy-requests.service.js';
import { ProviderSettingsService } from './provider-settings.service.js';
import { StepUp } from './step-up.js';
import { PlatformSupportController, SupportController } from './support.controller.js';
import { SupportService } from './support.service.js';
import { TenantActionsService } from './tenant-actions.service.js';

/** ADM: the platform console's API, for apps/admin (ADR 0031). Its connection and sign-in are in AuthModule. */
@Module({
  imports: [BillingModule],
  controllers: [
    PlatformAuthController,
    PlatformTenantsController,
    PlatformSettingsController,
    ProviderSettingsController,
    PlansController,
    PlatformAddonsController,
    AnnouncementsController,
    PlatformAnnouncementsController,
    PrivacyRequestsController,
    PlatformSupportController,
    SupportController,
  ],
  providers: [
    PlatformReader,
    ContactExportService,
    PlatformSettingsService,
    ProviderSettingsService,
    StepUp,
    PlansService,
    PlatformAddonsService,
    AnnouncementsService,
    PrivacyRequestsService,
    MetricsService,
    TenantActionsService,
    SupportService,
  ],
})
export class PlatformModule {}
