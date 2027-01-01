import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { signUpInput, signUpResendInput, signUpVerifyInput } from '@dip-ledger/contracts';
import { Public } from '../auth/decorators.js';
import { parse, type ApiRequest } from '../common/http.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { SignUpService } from './sign-up.service.js';

/** ONB-01, ONB-02: before any account or business exists, so no session is needed. */
@Controller('sign-up')
export class SignUpController {
  constructor(
    private readonly signUps: SignUpService,
    private readonly limits: RateLimiter,
  ) {}

  @Get()
  @Public()
  terms() {
    return this.signUps.terms();
  }

  @Post()
  @HttpCode(202)
  @Public()
  start(@Req() req: ApiRequest, @Body() body: unknown) {
    const input = parse(signUpInput, body);
    return this.limits.perAddress(req, 'signUp', () => this.signUps.start(input));
  }

  @Post('resend')
  @HttpCode(202)
  @Public()
  resend(@Body() body: unknown) {
    return this.signUps.resend(parse(signUpResendInput, body).signUpId);
  }

  @Post('verify')
  @Public()
  verify(@Body() body: unknown) {
    return this.signUps.verify(parse(signUpVerifyInput, body));
  }
}
