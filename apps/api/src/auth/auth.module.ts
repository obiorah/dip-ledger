import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { ConsoleDatabase, TenantDatabase } from '@dip-ledger/db';
import { TENANT_DATABASE } from '../database/database.module.js';
import { AuditService } from '../audit/audit.service.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { MailService } from '../mail/mail.service.js';
import { AuthController } from './auth.controller.js';
import { authSettingsFromEnv, createAuth } from './auth.config.js';
import { AuthGuard } from './auth.guard.js';
import { AUTH } from './auth.tokens.js';
import { EntitlementController } from './entitlement.controller.js';
import { EntitlementService } from './entitlement.service.js';
import { MeController } from './me.controller.js';
import { ReadOnlyGuard } from '../billing/read-only.guard.js';
import { SampleGuard } from '../onboarding/sample/sample.guard.js';
import {
  CONSOLE_DATABASE,
  ConsoleDatabaseLifecycle,
  consoleDatabaseFromEnv,
} from '../platform/console-database.js';
import { createPlatformAuth, PLATFORM_AUTH } from '../platform/platform-auth.js';
import { SupportAccess } from '../platform/support-access.js';
import { EntitlementGuard, PermissionGuard } from './permission.guard.js';

// PLT-03 to PLT-08, ROLE-02, BIL-08. The guards are global and run in this order on every route:
// who is calling, may they do this, does the plan include it, is the business read-only.
@Global()
@Module({
  controllers: [AuthController, MeController, EntitlementController],
  providers: [
    MailService,
    AuditService,
    RateLimiter,
    EntitlementService,
    {
      provide: AUTH,
      inject: [TENANT_DATABASE, MailService],
      useFactory: (database: TenantDatabase, mail: MailService) =>
        createAuth(authSettingsFromEnv(), database, mail),
    },
    // ADM-01, ADM-06 (ADR 0031): here because AuthGuard lets a platform admin in with the owner's consent.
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
    SupportAccess,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_GUARD, useClass: EntitlementGuard },
    { provide: APP_GUARD, useClass: ReadOnlyGuard },
    { provide: APP_GUARD, useClass: SampleGuard },
  ],
  exports: [
    AUTH,
    CONSOLE_DATABASE,
    PLATFORM_AUTH,
    MailService,
    AuditService,
    EntitlementService,
    RateLimiter,
  ],
})
export class AuthModule {}
