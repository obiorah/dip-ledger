import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { reportCrashes, ReportingLogger, startErrorReports } from './common/error-reports.js';
import { configureHttp, HTTP_OPTIONS } from './common/http-app.js';
import { assertReadyToStart } from './common/start-check.js';

startErrorReports('api');
reportCrashes();
assertReadyToStart();
const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  ...HTTP_OPTIONS,
  logger: new ReportingLogger(),
});
configureHttp(app);
// The web app and admin console call the API with the session cookie.
const origins = [process.env.APP_URL, process.env.ADMIN_URL].filter((url): url is string => !!url);
// RPT-12: the browser may read the name a download is saved under.
app.enableCors({
  origin: origins,
  credentials: true,
  exposedHeaders: ['content-disposition'],
});
app.enableShutdownHooks();
await app.listen(process.env.API_PORT ?? 4000);
