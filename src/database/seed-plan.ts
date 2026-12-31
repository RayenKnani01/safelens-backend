/**
 * Ajoute un site « TEST » avec un vrai plan d'évacuation public, pour essayer le plan pendant un exercice.
 *   npm run seed:plan
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { SiteBoardService } from '../site-board/site-board.service';
import { SitesService } from '../sites/sites.service';
import { UsersService } from '../users/users.service';
import { seedDemoPlan } from './demo-plan';

async function run() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const r = await seedDemoPlan(app.get(UsersService), app.get(SitesService), app.get(SiteBoardService));
    console.log(`${r.created ? '+ site TEST créé' : '= site TEST mis à jour'} : plan et ${r.signs} repères, affecté à ${r.staff.join(', ')}`);
  } finally {
    await app.close();
  }
}

run().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
