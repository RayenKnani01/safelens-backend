/**
 * Crée l'admin, un compte par rôle et des incidents de démo, et rattache à un site les incidents sans site. Idempotent.
 *   npm run seed
 */
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppModule } from '../app.module';
import { Role } from '../common/role.enum';
import { Incident } from '../incidents/incident.schema';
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

  // Comptes de démo : sites réels à la place de l'ancien « Site Démo », sauf si l'administrateur a déjà choisi.
  const codes: Partial<Record<Role, string[]>> = { [Role.Inspector]: ['EBM', 'SBR', 'NWR'], [Role.Supervisor]: ['EBM', 'ASH', 'SKH'] };
  for (const [, email, role] of DEMO_USERS) {
    const u = await users.findByEmail(email);
    if (!u || !codes[role] || u.siteIds?.length) continue;
    const ids = (await sites.find({ code: { $in: codes[role] }, active: true }).exec()).map((s: any) => String(s._id));
    if (!ids.length) continue;
    await users.update(String(u._id), { siteIds: ids });
    console.log(`+ ${email} : ${ids.length} site(s)`);
  }

  const n = await seedDemoIncidents(users, app.get(IncidentsService));
  if (n) console.log(`+ ${n} incidents de démo`);

  // Démo de la carte : rattache à un site les incidents qui n'en ont pas, selon leur type (déterministe).
  const incidents = app.get<Model<Incident>>(getModelToken(Incident.name));
  const byCode = new Map((await sites.find({ active: true }).exec()).map((s: any) => [s.code, s._id]));
  const BY_TYPE: Record<string, string[]> = {
    fire: ['GTP', 'EBM', 'STIR'], smoke: ['EBM', 'NWR', 'GTP'], leak: ['ASH', 'MSK', 'SKH'], spill: ['SKH', 'EZZ', 'ASH'],
    ppe: ['NWR', 'SEI', 'EBM'], fall: ['HSD', 'MSK'], electrical: ['GTP', 'SEI'], near_miss: ['EZZ', 'CES'], other: ['SBR', 'EBM'],
  };
  const orphans = (await incidents.find({ siteId: null }).sort({ createdAt: 1 }).exec()) as any[];
  let linked = 0;
  for (const [k, d] of orphans.entries()) {
    const codes = BY_TYPE[d.type] ?? BY_TYPE.other;
    const id = byCode.get(codes[k % codes.length]);
    if (!id) continue;
    await incidents.updateOne({ _id: d._id }, { $set: { siteId: id } }).exec();
    linked++;
  }
  if (linked) console.log(`+ ${linked} incident(s) rattaché(s) à un site`);
  await app.close();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
