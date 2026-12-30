import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { networkInterfaces } from 'os';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { setupApp } from './setup';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);
  setupApp(app, config.get<string[]>('corsOrigins', []));

  const doc = new DocumentBuilder()
    .setTitle('DerrickSafe API')
    .setDescription('Plateforme HSE — ETAP PFE')
    .setVersion('0.2.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc));

  const port = config.get<number>('port', 3000);
  await app.listen(port, '0.0.0.0');
  // Adresses à saisir dans l'application, sur un vrai téléphone.
  const local = Object.values(networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && !n.internal).map((n) => n!.address);
  for (const ip of local) if (/^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(ip)) console.log(`Téléphone : http://${ip}:${port}`);
}
bootstrap();
