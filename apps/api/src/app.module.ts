import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { DatabaseModule } from './database/database.module.js';
import { StorageModule } from './storage/storage.module.js';

@Module({ imports: [DatabaseModule, StorageModule], controllers: [AppController] })
export class AppModule {}
