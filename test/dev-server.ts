// API réelle avec une base en mémoire (sans MongoDB) — pour développer le web/mobile hors ligne.
// npm run start:mem   (données perdues à l'arrêt)
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { Role } from '../src/common/role.enum';
import { DEMO_PASSWORD, DEMO_USERS, seedDemoIncidents } from '../src/database/demo-data';
import { seedDemoPermits } from '../src/database/demo-permits';
import { seedDemoPlan } from '../src/database/demo-plan';
import { seedDemoPpe } from '../src/database/demo-ppe';
import { EmergenciesService } from '../src/emergencies/emergencies.service';
import { IncidentsService } from '../src/incidents/incidents.service';
import { PermitsService } from '../src/permits/permits.service';
import { PpeService } from '../src/ppe/ppe.service';
import { SiteBoardService } from '../src/site-board/site-board.service';
import { SitesService } from '../src/sites/sites.service';
import { UsersService } from '../src/users/users.service';
import { WeatherAlertsService } from '../src/weather/weather-alerts.service';
import { OpenMeteoClient } from '../src/weather/open-meteo.client';
import { dayOf } from '../src/weather/weather.rules';
import { createTestApp } from './test-app';

(async () => {
  const { app, ai, transcriber, mail, models, weather } = await createTestApp();
  // DANGER=fire : chaque analyse trouve un feu, pour essayer l'évacuation automatique.
  if (process.env.DANGER === 'fire') {
    transcriber.text = 'Il y a le feu au pied du bac 3.';
    ai.detections = [{ label: 'fire', confidence: 0.91, box: [0.2, 0.2, 0.4, 0.4] }];
    ai.proposal = { ...ai.proposal, title: 'Feu au pied du bac 3', description: 'Des flammes au pied du bac 3.', type: 'fire', probability: 4, consequence: 5, hazards: ['Incendie'], actions: ['Évacuer la zone'] };
  }
  // Météo inventée : un été dans le Sud, du vent demain, une tempête de sable après-demain.
  weather.enabled = true;
  const today = Date.parse(dayOf(new Date()));
  weather.hour = (p, _at, h, day) => {
    const d = Math.round((Date.parse(day) - today) / 86_400_000), south = Math.min(1, Math.max(0, 35 - p.lat) / 3.5), noon = Math.max(0, Math.sin(((h - 6) / 14) * Math.PI));
    const windy = south > 0.5 && ((d === 0 && h >= 14) || (d === 1 && h >= 9 && h < 18)), sand = south > 0.5 && d === 2 && h >= 11 && h < 17;
    return { temp: Math.round((17 + 6 * south + noon * (9 + 11 * south) - (d > 2 ? 6 : 0)) * 10) / 10, humidity: Math.round(55 - 43 * south), cloud: 5, wind: windy ? 34 : 14, gust: windy ? 62 : sand ? 52 : 24, dust: sand ? 400 + 500 * south : 40 };
  };
  weather.maxOf = (p, day) => 20 + Math.max(0, 36 - p.lat) * 2 + 14 * Math.sin(((Number(day.slice(5, 7)) - 4) / 12) * 2 * Math.PI);
  // WEATHER=real : la vraie météo d'Open-Meteo à la place.
  if (process.env.WEATHER === 'real') {
    const real = new OpenMeteoClient(new ConfigService());
    Object.assign(weather, { forecast: real.forecast.bind(real), past: real.past.bind(real), pastDays: real.pastDays.bind(real) });
  }
  // Les e-mails s'affichent ici au lieu de partir.
  const send = mail.send.bind(mail);
  mail.send = async (to, m) => {
    console.log(`\n[e-mail à ${to}]\n${m.text}\n`);
    await send(to, m);
  };
  const users = app.get(UsersService);
  await users.create({ fullName: 'Administrateur DerrickSafe', email: 'admin@safelens.tn', password: 'Admin@2026', role: Role.Admin });
  const siteIds = (await models.sites.find({}).exec()).slice(0, 3).map((s: any) => String(s._id));
  for (const [fullName, email, role] of DEMO_USERS) {
    await users.create({ fullName, email, password: DEMO_PASSWORD, role, siteIds: role === Role.Inspector || role === Role.Supervisor ? siteIds : [] });
  }
  const n = await seedDemoIncidents(users, app.get(IncidentsService));
  // Des incidents sur les sites des comptes de démo, pour comparer signalements et stock d'EPI.
  models.incidents.docs.forEach((d: any, i: number) => { d.siteId ??= new Types.ObjectId(siteIds[i % siteIds.length]); });
  await seedDemoPermits(users, app.get(PermitsService));
  await seedDemoPpe(users, app.get(PpeService));
  await seedDemoPlan(users, app.get(SitesService), app.get(SiteBoardService));
  // Comme en vrai : fin de validité vérifiée chaque minute.
  setInterval(() => void app.get(PermitsService).sweep(), 60_000);
  setInterval(() => void app.get(EmergenciesService).sweep(), 20_000);
  const alerts = app.get(WeatherAlertsService);
  await alerts.keepHistory().catch((e) => console.log(`Historique météo : ${e.message}`));
  await app.get(IncidentsService).fillWeather(200);
  await alerts.sweep();
  setInterval(() => void alerts.sweep(), 60_000);
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  console.log(`up on :${port} — admin@safelens.tn / Admin@2026, démo / ${DEMO_PASSWORD}, ${n} incidents`);
})();
