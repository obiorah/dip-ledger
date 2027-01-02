import { Module } from '@nestjs/common';
import { SyncHandlerRegistry } from './sync-handlers.js';
import { syncSettingsFromEnv } from './sync-keys.js';
import { SyncController } from './sync.controller.js';
import { SYNC_SETTINGS, SyncTokenService } from './sync-token.service.js';
import { SyncUploadService } from './sync-upload.service.js';
import { PinApprovalsService } from './pin-approvals.service.js';
import { SyncAttentionService } from './sync-attention.service.js';

// DEV-02, DEV-05, DEV-09: the PowerSync token, its public key, and uploads. Modules with synced
// tables import this module and register their handlers with SyncHandlerRegistry.
@Module({
  controllers: [SyncController],
  providers: [
    { provide: SYNC_SETTINGS, useFactory: () => syncSettingsFromEnv() },
    SyncHandlerRegistry,
    SyncTokenService,
    SyncUploadService,
    SyncAttentionService,
    PinApprovalsService,
  ],
  exports: [SyncHandlerRegistry],
})
export class SyncModule {}
