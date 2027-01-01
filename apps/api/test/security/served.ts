// NFR-06: what the API really serves, read from its code: every endpoint with its guards, every table a device uploads
// to. The security table in docs/SECURITY-REVIEW.md is made from it, and the attacks run over it.
import 'reflect-metadata';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { FeatureKey, Permission } from '@dip-ledger/domain';
import {
  COMPANY_WIDE,
  DEVICE_CREDENTIAL_ALLOWED,
  DEVICE_PIN_CHANGE,
  IS_PUBLIC,
  REQUIRED_ENTITLEMENT,
  REQUIRED_PERMISSION,
  USER_SCOPED,
} from '../../src/auth/decorators.js';
import { AppModule } from '../../src/app.module.js';
import { configureHttp, HTTP_OPTIONS } from '../../src/common/http-app.js';

export interface ServedRoute {
  /** Such as `POST /expenses/:expenseId/decision`, as the route registry names it. */
  route: string;
  method: string;
  path: string;
  handler: string;
  access: 'public' | 'user' | 'business';
  deviceCredential: boolean;
  beforePinChange: boolean;
  permission: Permission | null;
  /** Asked for the whole business, not for one station. */
  companyWide: boolean;
  features: readonly FeatureKey[];
  guards: string[];
}

const list = (value: unknown): string[] =>
  value === undefined ? ['/'] : Array.isArray(value) ? (value as string[]) : [value as string];

const joined = (...parts: string[]) =>
  `/${parts
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/')}`;

/** The API as it runs, and with it the list of its controllers. */
export async function bootDiscovered(): Promise<{ app: INestApplication; baseUrl: string }> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, DiscoveryModule],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
    ...HTTP_OPTIONS,
  });
  configureHttp(app);
  await app.listen(0, '127.0.0.1');
  return { app, baseUrl: await app.getUrl() };
}

export function servedRoutes(app: INestApplication): ServedRoute[] {
  const scanner = new MetadataScanner();
  const routes: ServedRoute[] = [];
  for (const { instance, metatype } of app.get(DiscoveryService).getControllers()) {
    if (!instance || !metatype) continue;
    const prototype = Object.getPrototypeOf(instance) as Record<string, object>;
    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = prototype[name]!;
      const paths = Reflect.getMetadata(PATH_METADATA, handler) as unknown;
      if (paths === undefined) continue;
      const mark = (key: string): unknown =>
        Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, metatype);
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
      const feature = mark(REQUIRED_ENTITLEMENT) as FeatureKey | readonly FeatureKey[] | undefined;
      const guards = [metatype, handler].flatMap(
        (on) => (Reflect.getMetadata(GUARDS_METADATA, on) as { name: string }[] | undefined) ?? [],
      );
      for (const prefix of list(Reflect.getMetadata(PATH_METADATA, metatype))) {
        for (const each of list(paths)) {
          const path = joined(prefix, each);
          routes.push({
            route: `${method} ${path}`,
            method,
            path,
            handler: `${metatype.name}.${name}`,
            access: mark(IS_PUBLIC) ? 'public' : mark(USER_SCOPED) ? 'user' : 'business',
            deviceCredential: mark(DEVICE_CREDENTIAL_ALLOWED) === true,
            beforePinChange: mark(DEVICE_PIN_CHANGE) === true,
            permission: (mark(REQUIRED_PERMISSION) as Permission | undefined) ?? null,
            companyWide: mark(COMPANY_WIDE) === true,
            features:
              feature === undefined ? [] : typeof feature === 'string' ? [feature] : feature,
            guards: guards.map((guard) => guard.name),
          });
        }
      }
    }
  }
  return routes.sort((a, b) => a.route.localeCompare(b.route));
}
