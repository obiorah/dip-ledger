import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { TenantDatabase } from '@dip-ledger/db';
import { TENANT_DATABASE } from '../database/database.module.js';
import { AuditService } from '../audit/audit.service.js';
import { MailService } from '../mail/mail.service.js';
import { AuthController } from './auth.controller.js';
import { authSettingsFromEnv, createAuth } from './auth.config.js';
import { AuthGuard } from './auth.guard.js';
import { AUTH } from './auth.tokens.js';
import { EntitlementController } from './entitlement.controller.js';
import { EntitlementService } from './entitlement.service.js';
import { MeController } from './me.controller.js';
import { ReadOnlyGuard } from '../billing/read-only.guard.js';
import { EntitlementGuard, PermissionGuard } from './permission.guard.js';

// PLT-03 to PLT-08, ROLE-02, BIL-08. The guards are global and run in this order on every route:
// who is calling, may they do this, does the plan include it, is the business read-only.
@Global()
@Module({
  controllers: [AuthController, MeController, EntitlementController],
  providers: [
    MailService,
    AuditService,
    EntitlementService,
    {
      provide: AUTH,
      inject: [TENANT_DATABASE, MailService],
      useFactory: (database: TenantDatabase, mail: MailService) =>
        createAuth(authSettingsFromEnv(), database, mail),
    },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_GUARD, useClass: EntitlementGuard },
    { provide: APP_GUARD, useClass: ReadOnlyGuard },
  ],
  exports: [AUTH, MailService, AuditService, EntitlementService],
})
export class AuthModule {}
