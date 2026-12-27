/**
 * Ajoute quatre permis de travail du jour, pour une démonstration. Ils expirent dans 8 heures.
 *   npm run seed:permits
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { PermitsService } from '../permits/permits.service';
import { UsersService } from '../users/users.service';
import { seedDemoPermits } from './demo-permits';

async function run() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    console.log(`+ ${await seedDemoPermits(app.get(UsersService), app.get(PermitsService))} permis du jour`);
  } finally {
    await app.close();
  }
}

run().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
