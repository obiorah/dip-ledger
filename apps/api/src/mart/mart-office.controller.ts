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
  Query,
} from '@nestjs/common';
import {
  quickKeysInput,
  stationQuery,
  tillDayQuery,
  tillDecisionInput,
  tillSettingsInput,
} from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { MartOfficeService } from './mart-office.service.js';

/** POS-02, POS-06, POS-11: the mart in the back office. Station scope is in the service. */
@Controller('mart')
export class MartOfficeController {
  constructor(private readonly office: MartOfficeService) {}

  @Get('quick-keys')
  @RequirePermission('station.setup')
  @RequireEntitlement('mart.pos')
  quickKeys(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.office.quickKeys(auth, parse(stationQuery, query).stationId);
  }

  @Put('quick-keys')
  @RequirePermission('station.setup')
  @RequireEntitlement('mart.pos')
  setQuickKeys(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.office.setQuickKeys(auth, parse(quickKeysInput, body));
  }

  /** Every member may read them, as /settings: the till and its pages need them. */
  @Get('settings')
  @RequireEntitlement('mart.pos')
  settings(@TenantCaller() auth: TenantAuth) {
    return this.office.settings(auth);
  }

  /** As the shifts' limits (BR-SHF-08): company settings. */
  @Patch('settings')
  @RequirePermission('company.settings.manage')
  @RequireEntitlement('mart.pos')
  updateSettings(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.office.updateSettings(auth, parse(tillSettingsInput, body));
  }

  @Get('tills')
  @RequirePermission('reports.station.view')
  @RequireEntitlement('mart.pos')
  tills(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    const { stationId, tradingDay } = parse(tillDayQuery, query);
    return this.office.tills(auth, stationId, tradingDay);
  }

  @Get('tills/:tillId')
  @RequirePermission('reports.station.view')
  @RequireEntitlement('mart.pos')
  till(@TenantCaller() auth: TenantAuth, @Param('tillId', ParseUUIDPipe) tillId: string) {
    return this.office.till(auth, tillId);
  }

  /** The shifts' variance permission decides a till's too (TillCloseService, TODO(PRD-GAP) there). */
  @Post('tills/:tillId/decision')
  @HttpCode(204)
  @RequirePermission('shift.variance.approve.tier1')
  @RequireEntitlement('mart.pos')
  decide(
    @TenantCaller() auth: TenantAuth,
    @Param('tillId', ParseUUIDPipe) tillId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.office.decide(auth, tillId, parse(tillDecisionInput, body));
  }
}
