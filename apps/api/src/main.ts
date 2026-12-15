import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

const app = await NestFactory.create(AppModule);
// The web app and admin console call the API with the session cookie.
const origins = [process.env.APP_URL, process.env.ADMIN_URL].filter((url): url is string => !!url);
app.enableCors({ origin: origins, credentials: true });
app.enableShutdownHooks();
await app.listen(process.env.API_PORT ?? 4000);
