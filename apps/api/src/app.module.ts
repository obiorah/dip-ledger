import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AuthModule } from './auth/auth.module.js';
import { DatabaseModule } from './database/database.module.js';
import { ShiftsModule } from './forecourt/shifts/shifts.module.js';
import { SetupModule } from './setup/setup.module.js';
import { StaffModule } from './staff/staff.module.js';
import { StorageModule } from './storage/storage.module.js';
import { SyncModule } from './sync/sync.module.js';

@Module({
  imports: [
    DatabaseModule,
    StorageModule,
    AuthModule,
    StaffModule,
    SyncModule,
    SetupModule,
    ShiftsModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
