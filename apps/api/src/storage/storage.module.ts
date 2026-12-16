import { Global, Module } from '@nestjs/common';
import { StorageService, storageConfigFromEnv } from './storage.service.js';

@Global()
@Module({
  providers: [
    { provide: StorageService, useFactory: () => new StorageService(storageConfigFromEnv()) },
  ],
  exports: [StorageService],
})
export class StorageModule {}
