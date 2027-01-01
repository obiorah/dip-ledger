import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { contactNumbersInput, ownNumbersInput } from '@dip-ledger/contracts';
import { CurrentAuth, RequirePermission, TenantCaller, UserScoped } from '../auth/decorators.js';
import { parse, type RequestAuth, type TenantAuth } from '../common/http.js';
import { ContactService } from './contact.service.js';

/** ONB-01, ONB-03: everyone sees and corrects their own numbers; an owner corrects their managers'. */
@Controller()
export class ContactController {
  constructor(private readonly contact: ContactService) {}

  @Get('me/contact')
  @UserScoped()
  own(@CurrentAuth() auth: RequestAuth) {
    return this.contact.own(auth);
  }

  @Put('me/contact')
  @UserScoped()
  saveOwn(@CurrentAuth() auth: RequestAuth, @Body() body: unknown) {
    return this.contact.saveOwn(auth, parse(ownNumbersInput, body));
  }

  @Post('me/contact/put-away')
  @HttpCode(204)
  @UserScoped()
  closeAsk(@CurrentAuth() auth: RequestAuth) {
    return this.contact.closeAsk(auth);
  }

  // company.settings.manage is the owners' alone (PRD 4.2), and seeing a manager's numbers is too.
  @Put('staff/:membershipId/contact')
  @HttpCode(204)
  @RequirePermission('company.settings.manage')
  saveManagers(
    @TenantCaller() auth: TenantAuth,
    @Param('membershipId', new ParseUUIDPipe({ version: '4' })) membershipId: string,
    @Body() body: unknown,
  ) {
    return this.contact.saveManagers(auth, membershipId, parse(contactNumbersInput, body));
  }
}
