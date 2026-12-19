import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  createNozzleInput,
  createPumpInput,
  createStationInput,
  createTankInput,
  meterPhotoInput,
  meterResetInput,
  pumpServiceInput,
  setCalibrationInput,
  updateNozzleInput,
  updatePumpInput,
  updateStationInput,
  updateTankInput,
} from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { StationSetupService } from './station-setup.service.js';

// SET-01, SET-03 to SET-06, SET-14. Nothing here is deleted: PATCH with `archived` takes it out of use.
// Station managers and accountants hold station.setup to look only; the service refuses their changes.

@Controller('stations')
export class StationSetupController {
  constructor(private readonly setup: StationSetupService) {}

  @Get('details')
  @RequirePermission('station.setup')
  list(@TenantCaller() auth: TenantAuth) {
    return this.setup.list(auth);
  }

  @Get(':id')
  @RequirePermission('station.setup')
  get(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.setup.get(auth, id);
  }

  @Post()
  @RequirePermission('station.setup')
  create(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.setup.create(auth, parse(createStationInput, body));
  }

  @Patch(':id')
  @HttpCode(204)
  @RequirePermission('station.setup')
  update(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.setup.update(auth, id, parse(updateStationInput, body));
  }

  @Post(':id/tanks')
  @RequirePermission('station.setup')
  @RequireEntitlement('forecourt.shifts')
  createTank(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.setup.createTank(auth, id, parse(createTankInput, body));
  }

  @Post(':id/pumps')
  @RequirePermission('station.setup')
  @RequireEntitlement('forecourt.shifts')
  createPump(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.setup.createPump(auth, id, parse(createPumpInput, body));
  }
}

@Controller()
@RequireEntitlement('forecourt.shifts')
export class ForecourtSetupController {
  constructor(private readonly setup: StationSetupService) {}

  @Patch('tanks/:id')
  @HttpCode(204)
  @RequirePermission('station.setup')
  updateTank(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.setup.updateTank(auth, id, parse(updateTankInput, body));
  }

  @Put('tanks/:id/calibration')
  @HttpCode(204)
  @RequirePermission('station.setup')
  setCalibration(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.setup.setCalibration(auth, id, parse(setCalibrationInput, body));
  }

  @Patch('pumps/:id')
  @HttpCode(204)
  @RequirePermission('station.setup')
  updatePump(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.setup.updatePump(auth, id, parse(updatePumpInput, body));
  }

  @Post('pumps/:id/service')
  @HttpCode(204)
  @RequirePermission('pump.service.set')
  setPumpService(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.setup.setPumpService(auth, id, parse(pumpServiceInput, body));
  }

  @Post('pumps/:id/nozzles')
  @RequirePermission('station.setup')
  addNozzle(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.setup.addNozzle(auth, id, parse(createNozzleInput, body));
  }

  @Patch('nozzles/:id')
  @HttpCode(204)
  @RequirePermission('station.setup')
  updateNozzle(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.setup.updateNozzle(auth, id, parse(updateNozzleInput, body));
  }

  @Get('nozzles/:id/meter-resets')
  @RequirePermission('station.setup')
  meterResets(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.setup.meterResets(auth, id);
  }

  @Post('nozzles/:id/meter-resets')
  @RequirePermission('station.setup')
  resetMeter(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.setup.resetMeter(auth, id, parse(meterResetInput, body));
  }

  @Post('meter-resets/photo-upload')
  @RequirePermission('station.setup')
  photoUpload(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.setup.meterPhotoUpload(auth, parse(meterPhotoInput, body).contentType);
  }
}
