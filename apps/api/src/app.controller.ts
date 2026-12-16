import { Controller, Get } from '@nestjs/common';
import { hello } from '@dip-ledger/domain';

@Controller()
export class AppController {
  @Get()
  getHello(): string {
    return hello('api');
  }
}
