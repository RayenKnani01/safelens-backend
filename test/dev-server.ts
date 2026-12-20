// API réelle avec une base en mémoire (sans MongoDB) — pour développer le web/mobile hors ligne.
// npm run start:mem   (données perdues à l'arrêt)
import { Role } from '../src/common/role.enum';
import { DEMO_PASSWORD, DEMO_USERS, seedDemoIncidents } from '../src/database/demo-data';
import { IncidentsService } from '../src/incidents/incidents.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

(async () => {
  const { app } = await createTestApp();
  const users = app.get(UsersService);
  await users.create({ fullName: 'Administrateur SafeLens', email: 'admin@safelens.tn', password: 'Admin@2026', role: Role.Admin });
  for (const [fullName, email, role] of DEMO_USERS) await users.create({ fullName, email, password: DEMO_PASSWORD, role });
  const n = await seedDemoIncidents(users, app.get(IncidentsService));
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  console.log(`up on :${port} — admin@safelens.tn / Admin@2026, démo / ${DEMO_PASSWORD}, ${n} incidents`);
})();
