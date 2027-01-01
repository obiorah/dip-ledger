import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import {
  createConsoleDatabase,
  isNull,
  platformAdmins,
  type ConsoleDatabase,
} from '@dip-ledger/db';

/** The console's connection (ADR 0031); null where DATABASE_CONSOLE_URL is not set, and no console is served. */
export const CONSOLE_DATABASE = Symbol('CONSOLE_DATABASE');

export const consoleDatabaseFromEnv = (): ConsoleDatabase | null =>
  process.env.DATABASE_CONSOLE_URL ? createConsoleDatabase(process.env.DATABASE_CONSOLE_URL) : null;

/** Who hears of something that concerns the whole platform. */
export const adminEmails = (database: ConsoleDatabase): Promise<string[]> =>
  database.tx(async (tx) =>
    (
      await tx
        .select({ email: platformAdmins.email })
        .from(platformAdmins)
        .where(isNull(platformAdmins.deactivatedAt))
    ).map(({ email }) => email),
  );

export const notServed = () =>
  new ServiceUnavailableException({
    code: 'CONSOLE_NOT_SET_UP',
    message: 'The platform console is not set up on this server.',
  });

/** As for the app's own role: the API does not start on a role that could see more than it should. */
@Injectable()
export class ConsoleDatabaseLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null) {}

  async onModuleInit(): Promise<void> {
    await this.database?.assertSafeRole();
  }
  async onApplicationShutdown(): Promise<void> {
    await this.database?.close();
  }
}
