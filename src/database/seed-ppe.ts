/**
 * Ajoute un stock d'EPI de démonstration (13 articles, 5 équipements contrôlés, une demande).
 *   npm run seed:ppe
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { PpeService } from '../ppe/ppe.service';
import { UsersService } from '../users/users.service';
import { seedDemoPpe } from './demo-ppe';

async function run() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    console.log(`+ ${await seedDemoPpe(app.get(UsersService), app.get(PpeService))} articles d'EPI`);
  } finally {
    await app.close();
  }
}

run().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
