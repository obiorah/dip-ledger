import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  APP_VERSION_HEADER,
  notMeInput,
  syncApproveInput,
  syncAttentionQuery,
  syncDealtInput,
  syncDecisionsInput,
  syncRefuseInput,
  syncTokenInput,
  syncUploadInput,
} from '@dip-ledger/contracts';
import {
  AllowsDeviceCredential,
  Public,
  RequirePermission,
  TenantCaller,
} from '../auth/decorators.js';
import { parse, type ApiRequest, type TenantAuth } from '../common/http.js';
import type { SyncSettings } from './sync-keys.js';
import { SYNC_SETTINGS, SyncTokenService } from './sync-token.service.js';
import { SyncUploadService } from './sync-upload.service.js';
import { PinApprovalsService } from './pin-approvals.service.js';
import { SyncAttentionService } from './sync-attention.service.js';

/** DEV-02: the station app's sync calls, and the key PowerSync checks its tokens with. */
@Controller('sync')
export class SyncController {
  constructor(
    private readonly tokens: SyncTokenService,
    private readonly uploads: SyncUploadService,
    private readonly attention: SyncAttentionService,
    private readonly approvals: PinApprovalsService,
    @Inject(SYNC_SETTINGS) private readonly settings: SyncSettings,
  ) {}

  /** Public: the PowerSync service fetches it. It holds only the public key, no tenant data. */
  @Public()
  @Get('jwks')
  jwks() {
    return { keys: [this.settings.jwk] };
  }

  @Post('token')
  @HttpCode(200)
  token(@TenantCaller() auth: TenantAuth, @Req() req: ApiRequest, @Body() body: unknown) {
    return this.tokens.issue(auth, parse(syncTokenInput, body ?? {}), appVersionOf(req));
  }

  /**
   * DEV-09: uploads held or refused at the caller's stations, for the back office "Needs attention"
   * list. Station scope is applied in the service.
   */
  @Get('attention')
  @RequirePermission('sync.attention.view')
  attentionList(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.attention.list(auth, parse(syncAttentionQuery, query ?? {}).view);
  }

  /** DEV-09: how many entries are open, so the page says when there are more than it lists. */
  @Get('attention/summary')
  @RequirePermission('sync.attention.view')
  attentionSummary(@TenantCaller() auth: TenantAuth) {
    return this.attention.summary(auth);
  }

  /**
   * DEV-09 (CTO, 28 Dec 2026): mark refused or flagged entries dealt with. The stations are checked
   * per entry in the service.
   */
  @Post('attention/dealt')
  @HttpCode(200)
  @RequirePermission('sync.attention.decide')
  dealt(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.attention.dealt(auth, parse(syncDealtInput, body));
  }

  /** DEV-09: apply a held upload. The station and the maker are checked in the service. */
  @Post('attention/:id/approve')
  @HttpCode(204)
  @RequirePermission('sync.attention.decide')
  async approve(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<void> {
    await this.attention.approve(auth, id, parse(syncApproveInput, body ?? {}).reason);
  }

  /** DEV-09: refuse a held upload, with a reason. */
  @Post('attention/:id/refuse')
  @HttpCode(204)
  @RequirePermission('sync.attention.decide')
  async refuse(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<void> {
    await this.attention.refuse(auth, id, parse(syncRefuseInput, body).reason);
  }

  /** SHF-06, POS-09: what the caller approved with their PIN on a phone. */
  @Get('pin-approvals')
  pinApprovals(@TenantCaller() auth: TenantAuth) {
    return this.approvals.mine(auth);
  }

  /** SHF-06, POS-09: "This was not me", about one of the caller's own. */
  @Post('pin-approvals/:id/not-me')
  @HttpCode(204)
  async notMe(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<void> {
    await this.approvals.notMe(auth, id, parse(notMeInput, body ?? {}));
  }

  /** DEV-09: a device asks what managers decided about the changes it was told are held. */
  @Post('decisions')
  @HttpCode(200)
  decisions(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.attention.decisions(auth, parse(syncDecisionsInput, body).opIds);
  }

  /**
   * A removed device may still upload, once, what it made before removal (DEV-02). A live device may
   * upload with only its credential while nobody is signed in on it (DEV-06, ADR 0010).
   */
  @AllowsDeviceCredential()
  @Post('upload')
  @HttpCode(200)
  upload(@Req() req: ApiRequest, @Body() body: unknown) {
    const input = parse(syncUploadInput, body);
    if (req.revokedDevice) return this.uploads.fromRevokedDevice(req.revokedDevice, input);
    const version = appVersionOf(req);
    if (req.credentialDevice) {
      const { tenantId, deviceId } = req.credentialDevice;
      return this.uploads.fromDevice(
        { tenantId, deviceId, userId: null, assignments: null },
        input,
        version,
      );
    }
    const auth = req.auth;
    if (!auth?.tenantId || !auth.membershipId)
      throw new Error('AuthGuard let a non-tenant caller in');
    return this.uploads.fromDevice(auth as TenantAuth, input, version);
  }
}

/** DEV-12: the version the station app sends with every call; null from a build that sends none. */
function appVersionOf(req: ApiRequest): string | null {
  const header = req.headers[APP_VERSION_HEADER];
  return typeof header === 'string' ? header : null;
}
