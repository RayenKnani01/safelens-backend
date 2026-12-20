/**
 * Crée l'admin, un site de démo et un compte par rôle. Idempotent.
 *   npm run seed
 */
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppModule } from '../app.module';
import { Role } from '../common/role.enum';
import { Site } from '../sites/site.schema';
import { UsersService } from '../users/users.service';

const DEMO_PASSWORD = 'Demo@2026';
const DEMO_USERS: [string, string, Role][] = [
  ['Inspecteur Démo', 'inspecteur@safelens.tn', Role.Inspector],
  ['Superviseur Démo', 'superviseur@safelens.tn', Role.Supervisor],
  ['Responsable HSE Démo', 'hse@safelens.tn', Role.HseManager],
  ['Direction Démo', 'direction@safelens.tn', Role.Viewer],
];

async function run() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const config = app.get(ConfigService);
  const users = app.get(UsersService);
  const sites = app.get<Model<Site>>(getModelToken(Site.name));

  const site =
    (await sites.findOne({ name: 'Site Démo' }).exec()) ??
    (await sites.create({ name: 'Site Démo', location: 'Tunisie' }));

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
  await app.close();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
