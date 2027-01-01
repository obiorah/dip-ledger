import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureHttp, HTTP_OPTIONS } from './common/http-app.js';
import { assertReadyToStart } from './common/start-check.js';

assertReadyToStart();
const app = await NestFactory.create<NestExpressApplication>(AppModule, HTTP_OPTIONS);
configureHttp(app);
// The web app and admin console call the API with the session cookie.
const origins = [process.env.APP_URL, process.env.ADMIN_URL].filter((url): url is string => !!url);
app.enableCors({ origin: origins, credentials: true });
app.enableShutdownHooks();
await app.listen(process.env.API_PORT ?? 4000);
