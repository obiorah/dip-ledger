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
  promotionInput,
  quickKeysInput,
  receiptQuery,
  stationQuery,
  tillDayQuery,
  tillDecisionInput,
  tillSettingsInput,
  tillTerminalInput,
} from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { MartOfficeService } from './mart-office.service.js';
import { MartPromotionsService } from './mart-promotions.service.js';
import { TillReceiptsService } from './till-receipts.service.js';
import { TillTerminalsService } from './till-terminals.js';

/** POS-02, POS-06, POS-11: the mart in the back office. Station scope is in the service. */
@Controller('mart')
export class MartOfficeController {
  constructor(
    private readonly office: MartOfficeService,
    private readonly promotions: MartPromotionsService,
    private readonly receipts: TillReceiptsService,
    private readonly terminals: TillTerminalsService,
  ) {}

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

  /** PRD-GAPS No. 112 (ADR 0038): a card terminal's total of a closed shop till. */
  @Post('tills/:tillId/terminals')
  @HttpCode(204)
  @RequirePermission('till.close')
  @RequireEntitlement('mart.pos')
  terminal(
    @TenantCaller() auth: TenantAuth,
    @Param('tillId', ParseUUIDPipe) tillId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.terminals.enter(auth, tillId, parse(tillTerminalInput, body));
  }

  /** POS-09: an older receipt for a return, read live by the till of its own station. */
  @Get('receipts')
  @RequirePermission('mart.return')
  @RequireEntitlement('mart.pos')
  receipt(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    const { stationId, receiptNo } = parse(receiptQuery, query);
    return this.receipts.receipt(auth, stationId, receiptNo);
  }

  /** POS-06: whoever sees station setup sees its promotions (TODO(PRD-GAP) in the service). */
  @Get('promotions')
  @RequirePermission('station.setup')
  @RequireEntitlement('mart.pos')
  promotionList(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.promotions.list(auth, parse(stationQuery, query).stationId);
  }

  /** POS-06: a promotion gives goods away, so whoever sets prices sets one up. */
  @Post('promotions')
  @RequirePermission('price.set')
  @RequireEntitlement('mart.pos')
  createPromotion(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.promotions.create(auth, parse(promotionInput, body));
  }

  @Post('promotions/:promotionId/stop')
  @HttpCode(200)
  @RequirePermission('price.set')
  @RequireEntitlement('mart.pos')
  stopPromotion(
    @TenantCaller() auth: TenantAuth,
    @Param('promotionId', ParseUUIDPipe) promotionId: string,
  ) {
    return this.promotions.stop(auth, promotionId);
  }
}
