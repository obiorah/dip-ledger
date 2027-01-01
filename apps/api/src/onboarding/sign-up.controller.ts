import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { signUpInput, signUpResendInput, signUpVerifyInput } from '@dip-ledger/contracts';
import { Public } from '../auth/decorators.js';
import { parse } from '../common/http.js';
import { SignUpService } from './sign-up.service.js';

/** ONB-01, ONB-02: before any account or business exists, so no session is needed. */
@Controller('sign-up')
export class SignUpController {
  constructor(private readonly signUps: SignUpService) {}

  @Get()
  @Public()
  terms() {
    return this.signUps.terms();
  }

  @Post()
  @HttpCode(202)
  @Public()
  start(@Body() body: unknown) {
    return this.signUps.start(parse(signUpInput, body));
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
