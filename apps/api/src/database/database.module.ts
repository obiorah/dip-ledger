import {
  Global,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { createTenantDatabase, type TenantDatabase } from '@dip-ledger/db';

/** Inject with `@Inject(TENANT_DATABASE)`. It offers withTenant only: no query runs without a tenant. */
export const TENANT_DATABASE = Symbol('TENANT_DATABASE');

@Injectable()
class DatabaseLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(TENANT_DATABASE) private readonly database: TenantDatabase) {}

  // PLT-02: refuse to start if DATABASE_URL points at a role that could skip row-level security.
  onModuleInit(): Promise<void> {
    return this.database.assertSafeAppRole();
  }

  onApplicationShutdown(): Promise<void> {
    return this.database.close();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: TENANT_DATABASE,
      useFactory: (): TenantDatabase => {
        const url = process.env.DATABASE_URL;
        if (!url) throw new Error('DATABASE_URL is not set. Add it to .env (see .env.example).');
        return createTenantDatabase(url);
      },
    },
    DatabaseLifecycle,
  ],
  exports: [TENANT_DATABASE],
})
export class DatabaseModule {}
