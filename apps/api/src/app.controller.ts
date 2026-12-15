import { Controller, Get } from '@nestjs/common';
import { hello } from '@dip-ledger/domain';
import { Public } from './auth/decorators.js';

@Controller()
export class AppController {
  @Public()
  @Get()
  getHello(): string {
    return hello('api');
  }
}
