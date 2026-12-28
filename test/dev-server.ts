// API réelle avec une base en mémoire (sans MongoDB) — pour développer le web/mobile hors ligne.
// npm run start:mem   (données perdues à l'arrêt)
import { Types } from 'mongoose';
import { Role } from '../src/common/role.enum';
import { DEMO_PASSWORD, DEMO_USERS, seedDemoIncidents } from '../src/database/demo-data';
import { seedDemoPermits } from '../src/database/demo-permits';
import { seedDemoPpe } from '../src/database/demo-ppe';
import { EmergenciesService } from '../src/emergencies/emergencies.service';
import { IncidentsService } from '../src/incidents/incidents.service';
import { PermitsService } from '../src/permits/permits.service';
import { PpeService } from '../src/ppe/ppe.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

(async () => {
  const { app, mail, models } = await createTestApp();
  // Les e-mails s'affichent ici au lieu de partir.
  const send = mail.send.bind(mail);
  mail.send = async (to, m) => {
    console.log(`\n[e-mail à ${to}]\n${m.text}\n`);
    await send(to, m);
  };
  const users = app.get(UsersService);
  await users.create({ fullName: 'Administrateur SafeLens', email: 'admin@safelens.tn', password: 'Admin@2026', role: Role.Admin });
  const siteIds = (await models.sites.find({}).exec()).slice(0, 3).map((s: any) => String(s._id));
  for (const [fullName, email, role] of DEMO_USERS) {
    await users.create({ fullName, email, password: DEMO_PASSWORD, role, siteIds: role === Role.Inspector || role === Role.Supervisor ? siteIds : [] });
  }
  const n = await seedDemoIncidents(users, app.get(IncidentsService));
  // Des incidents sur les sites des comptes de démo, pour comparer signalements et stock d'EPI.
  models.incidents.docs.forEach((d: any, i: number) => { d.siteId ??= new Types.ObjectId(siteIds[i % siteIds.length]); });
  await seedDemoPermits(users, app.get(PermitsService));
  await seedDemoPpe(users, app.get(PpeService));
  // Comme en vrai : fin de validité vérifiée chaque minute.
  setInterval(() => void app.get(PermitsService).sweep(), 60_000);
  setInterval(() => void app.get(EmergenciesService).sweep(), 20_000);
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  console.log(`up on :${port} — admin@safelens.tn / Admin@2026, démo / ${DEMO_PASSWORD}, ${n} incidents`);
})();
