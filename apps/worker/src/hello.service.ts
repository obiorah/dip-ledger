import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { hello } from '@dip-ledger/domain';

@Injectable()
export class HelloService implements OnApplicationBootstrap {
  private readonly logger = new Logger(HelloService.name);

  onApplicationBootstrap(): void {
    this.logger.log(hello('worker'));
  }
}
