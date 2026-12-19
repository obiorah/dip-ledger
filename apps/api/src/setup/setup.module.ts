import { Module } from '@nestjs/common';
import { SyncModule } from '../sync/sync.module.js';
import { CatalogueController, FuelProductsController } from './catalogue.controller.js';
import { CatalogueService } from './catalogue.service.js';
import { PricesController } from './prices.controller.js';
import { PricesService } from './prices.service.js';
import { PumpServiceService } from './pump-service.service.js';
import { ForecourtSetupController, StationSetupController } from './station-setup.controller.js';
import { StationSetupService } from './station-setup.service.js';

// SET-01 to SET-14: stations, tanks, pumps, nozzles, products, the catalogue and prices.
@Module({
  imports: [SyncModule],
  controllers: [
    StationSetupController,
    ForecourtSetupController,
    FuelProductsController,
    CatalogueController,
    PricesController,
  ],
  providers: [StationSetupService, PumpServiceService, CatalogueService, PricesService],
})
export class SetupModule {}
