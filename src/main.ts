import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { setupApp } from './setup';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);
  setupApp(app, config.get<string[]>('corsOrigins', []));

  const doc = new DocumentBuilder()
    .setTitle('SafeLens API')
    .setDescription('Plateforme HSE — ETAP PFE')
    .setVersion('0.2.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc));

  await app.listen(config.get<number>('port', 3000), '0.0.0.0');
}
bootstrap();
