import { Module } from '@nestjs/common';
import { BusinessExportController } from './business-export.controller.js';
import { BusinessExportQueue } from './business-export-queue.js';
import { BusinessExportService } from './business-export.service.js';

@Module({
  controllers: [BusinessExportController],
  providers: [BusinessExportService, BusinessExportQueue],
})
export class BusinessExportModule {}
