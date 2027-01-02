import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AuthModule } from './auth/auth.module.js';
import { DatabaseModule } from './database/database.module.js';
import { ShiftsModule } from './forecourt/shifts/shifts.module.js';
import { MartModule } from './mart/mart.module.js';
import { InboxModule, NotificationsModule } from './notifications/notifications.module.js';
import { BusinessExportModule } from './business-export/business-export.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { SetupModule } from './setup/setup.module.js';
import { StaffModule } from './staff/staff.module.js';
import { StorageModule } from './storage/storage.module.js';
import { SyncModule } from './sync/sync.module.js';
import { WetStockModule } from './forecourt/wet-stock/wet-stock.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { BankingModule } from './banking/banking.module.js';
import { ExpensesModule } from './expenses/expenses.module.js';
import { BillingModule } from './billing/billing.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { OnboardingModule } from './onboarding/onboarding.module.js';

@Module({
  imports: [
    DatabaseModule,
    NotificationsModule,
    StorageModule,
    AuthModule,
    StaffModule,
    SyncModule,
    SetupModule,
    ShiftsModule,
    ReportsModule,
    BusinessExportModule,
    InboxModule,
    MartModule,
    WetStockModule,
    DocumentsModule,
    BankingModule,
    ExpensesModule,
    OnboardingModule,
    BillingModule,
    PlatformModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
