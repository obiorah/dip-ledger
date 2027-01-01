import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import {
  acceptInvitationInput,
  createInvitationInput,
  redeemInviteCodeInput,
  resetPinInput,
  roleAssignmentInput,
  unlockPinInput,
} from '@dip-ledger/contracts';
import { parse, type ApiRequest, type TenantAuth } from '../common/http.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { Public, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { deviceCredentialFrom } from '../device/device.service.js';
import { InvitationService } from './invitation.service.js';
import { StaffService } from './staff.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('staff')
export class StaffController {
  constructor(
    private readonly staff: StaffService,
    private readonly invitations: InvitationService,
  ) {}

  @Get()
  @RequirePermission('staff.edit')
  list(@TenantCaller() auth: TenantAuth) {
    return this.staff.list(auth);
  }

  @Post('invitations')
  @RequirePermission('staff.invite')
  invite(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.invitations.create(auth, parse(createInvitationInput, body));
  }

  @Get('invitations')
  @RequirePermission('staff.invite')
  listInvitations(@TenantCaller() auth: TenantAuth) {
    return this.invitations.list(auth);
  }

  @Post('invitations/:id/revoke')
  @HttpCode(204)
  @RequirePermission('staff.invite')
  revokeInvitation(@TenantCaller() auth: TenantAuth, @Param('id', uuid) id: string) {
    return this.invitations.revoke(auth, id);
  }

  @Post(':membershipId/deactivate')
  @HttpCode(204)
  @RequirePermission('staff.edit')
  deactivate(
    @TenantCaller() auth: TenantAuth,
    @Param('membershipId', uuid) membershipId: string,
    @Body() body: unknown,
  ) {
    const reason = (body as { reason?: unknown } | undefined)?.reason;
    return this.staff.deactivate(
      auth,
      membershipId,
      typeof reason === 'string' ? reason.slice(0, 500) : null,
    );
  }

  @Post(':membershipId/reactivate')
  @HttpCode(204)
  @RequirePermission('staff.edit')
  reactivate(
    @TenantCaller() auth: TenantAuth,
    @Param('membershipId', uuid) membershipId: string,
    @Body() body: unknown,
  ) {
    const reason = (body as { reason?: unknown } | undefined)?.reason;
    return this.staff.reactivate(
      auth,
      membershipId,
      typeof reason === 'string' ? reason.slice(0, 500) : null,
    );
  }

  @Post(':membershipId/roles')
  @RequirePermission('staff.edit')
  assignRole(
    @TenantCaller() auth: TenantAuth,
    @Param('membershipId', uuid) membershipId: string,
    @Body() body: unknown,
  ) {
    return this.staff.assignRole(auth, membershipId, parse(roleAssignmentInput, body));
  }

  @Post(':membershipId/roles/:assignmentId/revoke')
  @HttpCode(204)
  @RequirePermission('staff.edit')
  revokeRole(
    @TenantCaller() auth: TenantAuth,
    @Param('membershipId', uuid) membershipId: string,
    @Param('assignmentId', uuid) assignmentId: string,
  ) {
    return this.staff.revokeRole(auth, membershipId, assignmentId);
  }

  @Post(':membershipId/pin/reset')
  @HttpCode(204)
  @RequirePermission('staff.edit')
  resetPin(
    @TenantCaller() auth: TenantAuth,
    @Param('membershipId', uuid) membershipId: string,
    @Body() body: unknown,
  ) {
    return this.staff.resetPin(auth, membershipId, parse(resetPinInput, body));
  }

  @Post(':membershipId/pin/unlock')
  @HttpCode(204)
  @RequirePermission('staff.edit')
  unlockPin(
    @TenantCaller() auth: TenantAuth,
    @Param('membershipId', uuid) membershipId: string,
    @Body() body: unknown,
  ) {
    return this.staff.unlockPin(auth, membershipId, parse(unlockPinInput, body));
  }
}

/** The invitee's side of PLT-04. No session: the token or the device credential is the proof. */
@Controller('invitations')
export class InvitationAcceptController {
  constructor(
    private readonly invitations: InvitationService,
    private readonly limits: RateLimiter,
  ) {}

  @Public()
  @Post('accept')
  accept(@Req() req: ApiRequest, @Body() body: unknown) {
    const input = parse(acceptInvitationInput, body);
    return this.limits.perAddress(
      req,
      'secret',
      () => this.invitations.accept(input),
      () => true,
    );
  }

  @Public()
  @Post('redeem-code')
  redeemCode(@Req() req: ApiRequest, @Body() body: unknown) {
    const device = deviceCredentialFrom(req);
    const input = parse(redeemInviteCodeInput, body);
    return this.limits.perAddress(
      req,
      'secret',
      () => this.invitations.redeemCode(device, input, req.headers['user-agent']),
      () => true,
    );
  }
}
