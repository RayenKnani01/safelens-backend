import { INestApplication, ValidationPipe } from '@nestjs/common';

/** Réglages communs à l'application et aux tests. */
export function setupApp(app: INestApplication, corsOrigins: string[]) {
  app.enableCors({ origin: corsOrigins });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
}
