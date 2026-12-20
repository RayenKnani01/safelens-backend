/**
 * Crée l'admin, un site de démo, un compte par rôle et des incidents de démo. Idempotent.
 *   npm run seed
 */
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppModule } from '../app.module';
import { Role } from '../common/role.enum';
import { IncidentsService } from '../incidents/incidents.service';
import { Site } from '../sites/site.schema';
import { UsersService } from '../users/users.service';
import { DEMO_PASSWORD, DEMO_USERS, seedDemoIncidents } from './demo-data';

async function run() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const config = app.get(ConfigService);
  const users = app.get(UsersService);
  const sites = app.get<Model<Site>>(getModelToken(Site.name));

  // Sites réels (ajoutés au démarrage) ; l'ancien « Site Démo » n'apparaît plus dans les choix.
  await sites.updateOne({ name: 'Site Démo' }, { $set: { active: false } }).exec();
  const site = (await sites.findOne({ code: 'EBM' }).exec())!;

  const admin = config.getOrThrow<{ email: string; password: string; name: string }>('admin');
  const all: [string, string, Role, string][] = [
    [admin.name, admin.email, Role.Admin, admin.password],
    ...DEMO_USERS.map(([n, e, r]) => [n, e, r, DEMO_PASSWORD] as [string, string, Role, string]),
  ];
  for (const [fullName, email, role, password] of all) {
    if (await users.findByEmail(email)) continue;
    await users.create({ fullName, email, role, password, siteId: String(site._id) });
    console.log(`+ ${email} (${role})`);
  }

  const n = await seedDemoIncidents(users, app.get(IncidentsService));
  if (n) console.log(`+ ${n} incidents de démo`);
  await app.close();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
