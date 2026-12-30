import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { IncidentsService } from '../src/incidents/incidents.service';
import { PermitType } from '../src/permits/permit.catalog';
import { UsersService } from '../src/users/users.service';
import { WeatherAlertsService } from '../src/weather/weather-alerts.service';
import { adjusted, assess, betterSlot, effectOn, episode, heatIndex, heatLevel, hoursText, Reading, sandLevel, visibilityKm, windLevel, workRest } from '../src/weather/weather.rules';
import { WeatherService } from '../src/weather/weather.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@2026';
const REAL_TIMERS = ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] as const;
/** Heure de Tunis. */
const tunis = (day: string, time: string) => new Date(`${day}T${time}:00+01:00`);
const clock = (d: Date) => jest.useFakeTimers({ now: d, doNotFake: [...REAL_TIMERS] });
const DAY = '2026-07-15', NEXT = '2026-07-16';

describe('Weather rules', () => {
  const r = (x: Partial<Reading>): Reading => ({ at: new Date(), temp: 24, humidity: 30, wind: 10, gust: 18, cloud: 0, day: true, dust: 20, ...x });

  it('follows the NIOSH work and rest table', () => {
    // Exemple donné par NIOSH : 90 °F, ciel voilé, 50 % d'humidité → 103 °F, soit 30 minutes de repos par heure de travail modéré.
    const f = adjusted(r({ temp: (90 - 32) / 1.8, humidity: 50, cloud: 50 }));
    expect(f).toBe(103);
    expect(workRest(f)).toEqual({ light: 60, moderate: 30, heavy: 20 });
    expect(workRest(94)).toEqual({ light: 60, moderate: 60, heavy: 60 });
    expect(workRest(108)).toEqual({ light: 35, moderate: 0, heavy: 0 });
    expect(workRest(130)).toEqual({ light: 0, moderate: 0, heavy: 0 });
    expect([94, 95, 100, 108].map((x) => heatLevel(workRest(x), 120))).toEqual([0, 1, 2, 3]);
    // Même température : le soleil et l'humidité aggravent, la nuit allège.
    expect(adjusted(r({ temp: 35, humidity: 10 }))).toBe(100);
    expect(adjusted(r({ temp: 35, humidity: 10, day: false }))).toBe(87);
    expect(adjusted(r({ temp: 35, humidity: 80, cloud: 95 }))).toBe(104);
  });

  it('needs the heat index to agree, so that mild humid days stay quiet', () => {
    // Tableau du service météo américain : 90 °F et 70 % → 106 ; 100 °F et 40 % → 109 ; 80 °F et 40 % → 80.
    expect([[90, 70], [100, 40], [80, 40]].map(([f, h]) => Math.round(heatIndex((f - 32) / 1.8, h)))).toEqual([106, 109, 80]);
    const level = (temp: number, humidity: number, cloud = 0) => assess(r({ temp, humidity, cloud })).heat;
    expect([level(25, 85), level(28, 70), level(31, 65), level(34, 70)]).toEqual([0, 1, 2, 3]); // bord de mer
    expect([level(31, 15), level(36, 12), level(40, 12), level(43, 12)]).toEqual([1, 2, 2, 3]); // désert
    expect(assess(r({ temp: 28, humidity: 70 })).work.moderate).toBe(60);
  });

  it('rates wind and sand', () => {
    expect([44, 45, 71, 72].map((g) => windLevel(g))).toEqual([0, 2, 2, 3]);
    expect(windLevel(40, 36)).toBe(2);
    expect(visibilityKm(429)).toBeCloseTo(3, 1);
    expect(visibilityKm(699)).toBeCloseTo(1.5, 1);
    expect(visibilityKm(30)).toBeNull();
    expect([[20, 60], [500, 20], [500, 50], [900, 20], [900, 50], [null, 80]].map(([d, g]) => sandLevel(d as number | null, g as number).level)).toEqual([0, 1, 2, 2, 3, 0]);
  });

  it('knows which work each danger stops', () => {
    expect(effectOn(PermitType.Lifting, 'wind', 2)).toBe('stop');
    expect(effectOn(PermitType.Excavation, 'wind', 2)).toBeNull();
    expect(effectOn(PermitType.Excavation, 'sand', 3)).toBe('stop');
    expect(effectOn(PermitType.ConfinedSpace, 'sand', 3)).toBe('care');
    expect(effectOn(PermitType.HotWork, 'heat', 3)).toBe('care');
    expect(effectOn(PermitType.HotWork, 'heat', 1)).toBeNull();
  });

  it('gives the hours of the alert and the worst hours', () => {
    const hours = Array.from({ length: 24 }, (_, i) => assess(r({ at: new Date(tunis(DAY, '00:00').getTime() + i * 3_600_000), temp: i >= 12 && i < 16 ? 42 : i >= 9 && i < 19 ? 36 : 22, humidity: 12 })));
    const e = episode(hours, 'heat')!;
    expect(e).toMatchObject({ level: 3, peak: 42, work: 0 });
    expect([hoursText(e.from, e.to), hoursText(e.worstFrom, e.worstTo)]).toEqual(['de 9 h à 19 h', 'de 12 h à 16 h']);
    expect(episode(hours, 'wind')).toBeNull();
    const slot = betterSlot(PermitType.HotWork, hours, tunis(DAY, '12:00'), tunis(DAY, '15:00'), tunis(DAY, '04:00'))!;
    expect(slot).toEqual({ from: tunis(DAY, '05:00'), to: tunis(DAY, '08:00'), clear: true });
  });
});

describe('Weather', () => {
  let app: INestApplication;
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let alerts: WeatherAlertsService;
  let south: any, coast: any, office: any;
  const ids: Record<string, string> = {}, tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const get = (who: string, path: string) => http().get(path).set(as(who));
  const inbox = async (who: string) => (await get(who, '/notifications').expect(200)).body.items as any[];
  /** Les sessions durent une heure : à refaire quand l'horloge avance. */
  const login = async (...who: string[]) => { for (const w of who) tokens[w] = (await http().post('/auth/login').send({ email: `${w}@test.tn`, password: PASSWORD })).body.accessToken; };
  const near = (p: { lat: number }, s: any) => Math.abs(p.lat - s.lat) < 0.01;
  /** Chaleur au sud seulement, de `a` à `b` heures. */
  const heat = (temp: number, a = 10, b = 17, day = DAY) => { t.weather.hour = (p, _at, h, d) => (near(p, south) && d === day && h >= a && h < b ? { temp, humidity: 12, cloud: 0 } : {}); };

  beforeEach(async () => {
    clock(tunis(DAY, '05:30'));
    t = await createTestApp();
    app = t.app;
    t.weather.enabled = true;
    alerts = app.get(WeatherAlertsService);
    const by = (code: string) => t.models.sites.docs.find((s: any) => s.code === code);
    [south, coast, office] = [by('EBM'), by('SKH'), by('HQ')];
    for (const [name, role, sites] of [
      ['sami', Role.Inspector, [south]], ['amira', Role.Inspector, [south, coast]], ['karim', Role.Supervisor, [south]], ['leila', Role.Supervisor, []],
      ['loin', Role.Inspector, [coast]], ['bureau', Role.Inspector, [office]], ['hse', Role.HseManager, []], ['direction', Role.Viewer, []], ['admin', Role.Admin, []],
    ] as [string, Role, any[]][]) {
      const u = await app.get(UsersService).create({ fullName: name, email: `${name}@test.tn`, password: PASSWORD, role, siteIds: sites.map((s) => String(s._id)) });
      ids[name] = String(u._id);
      await login(name);
    }
  });
  afterEach(async () => {
    await app.close();
    jest.useRealTimers();
  });

  it('warns the team before the heat, once, with the breaks to take', async () => {
    heat(36);
    expect(await alerts.sweep(tunis(DAY, '06:30'))).toEqual({ alerts: 0, permits: 0 }); // trop tôt : la chaleur commence à 10 h
    expect(await alerts.sweep(tunis(DAY, '07:05'))).toEqual({ alerts: 1, permits: 0 });
    for (const who of ['sami', 'amira', 'karim', 'leila', 'hse']) {
      expect(await inbox(who)).toMatchObject([{ kind: 'weather_alert', title: 'Forte chaleur · El Borma, de 10 h à 17 h', targetId: String(south._id) }]);
    }
    expect((await inbox('sami'))[0].body).toBe('Jusqu’à 36 °C. Par heure : 30 min de travail, 30 min de pause à l’ombre. Un verre d’eau toutes les 15 à 20 minutes.');
    for (const who of ['loin', 'bureau', 'direction', 'admin']) expect(await inbox(who)).toEqual([]);

    expect((await alerts.sweep(tunis(DAY, '08:00'))).alerts).toBe(0);
    // La prévision s'aggrave : une nouvelle alerte, plus forte.
    heat(43);
    clock(tunis(DAY, '08:10'));
    await login('sami');
    await app.get(WeatherService).refresh(true);
    expect((await alerts.sweep(tunis(DAY, '08:10'))).alerts).toBe(1);
    expect((await inbox('sami'))[0]).toMatchObject({ title: 'Chaleur dangereuse · El Borma, de 10 h à 17 h', body: expect.stringContaining('reportez les travaux physiques') });
    expect((await get('sami', '/weather/alerts').expect(200)).body).toMatchObject([{ level: 3, hazard: 'heat', people: 5, test: false }, { level: 2 }]);
  });

  it('sends one message when several sites are concerned, and never for the office', async () => {
    t.weather.hour = (_p, _at, h, d) => (d === DAY && h >= 8 && h < 12 ? { gust: 80 } : {});
    const sites = t.models.sites.docs.length;
    expect((await alerts.sweep(tunis(DAY, '06:00'))).alerts).toBe(sites - 1);
    expect(await inbox('hse')).toHaveLength(1);
    expect((await inbox('hse'))[0]).toMatchObject({ title: `Alerte météo sur ${sites - 1} sites`, targetId: null });
    expect((await inbox('amira'))[0].title).toBe('Alerte météo sur 2 sites');
    expect(await inbox('bureau')).toEqual([]);
  });

  it('sends a moderate wind to the supervisors only', async () => {
    t.weather.hour = (p, _at, h) => (near(p, south) && h >= 8 && h < 12 ? { gust: 50 } : {});
    expect((await alerts.sweep(tunis(DAY, '06:00'))).alerts).toBe(1);
    for (const who of ['karim', 'leila', 'hse']) expect((await inbox(who))[0]).toMatchObject({ title: 'Vent fort · El Borma, de 8 h à 12 h', body: 'Rafales jusqu’à 50 km/h. Pas de levage ni de travail en hauteur.' });
    for (const who of ['sami', 'amira']) expect(await inbox(who)).toEqual([]);
  });

  it('lets people sleep unless there is real danger', async () => {
    t.weather.hour = (p, _at, h) => (near(p, south) && h < 4 ? { gust: 50 } : near(p, coast) && h < 4 ? { gust: 90 } : {});
    expect((await alerts.sweep(tunis(DAY, '01:00'))).alerts).toBe(1);
    expect(await inbox('sami')).toEqual([]);
    expect((await inbox('loin'))[0].title).toBe('Vent très violent · La Skhira, de 0 h à 4 h');
  });

  it('shows every site to everyone, and one site hour by hour', async () => {
    heat(43);
    const w = (await get('sami', '/weather').expect(200)).body;
    expect(w).toMatchObject({ enabled: true, fresh: true, replay: null, windLimit: 45, windStop: 72 });
    expect(w.sites).toHaveLength(t.models.sites.docs.length);
    const s = w.sites.find((x: any) => x.siteId === String(south._id));
    expect(s.days).toHaveLength(5);
    expect(s.days[0]).toMatchObject({ day: DAY, level: 3, tempMax: 43, episodes: [{ hazard: 'heat', level: 3 }] });
    expect(s.now).toMatchObject({ temp: 24, heat: 0 });
    const one = (await get('direction', `/weather/sites/${south._id}`).expect(200)).body;
    expect(one.hours[0].at).toBe(tunis(DAY, '05:00').toISOString()); // les heures passées ne servent plus
    await get('sami', '/weather/sites/64b000000000000000000000').expect(404);
    await http().get('/weather').expect(401);
    expect(t.weather.calls).toBe(1); // une seule demande pour tous les sites
  });

  it('keeps the last forecast without network, then stops trusting it', async () => {
    heat(43);
    await get('sami', '/weather').expect(200);
    t.weather.fail = true;
    clock(tunis(DAY, '07:30'));
    expect((await alerts.sweep(tunis(DAY, '07:30'))).alerts).toBe(1);
    clock(tunis(DAY, '18:00'));
    await login('sami');
    expect((await get('sami', '/weather')).body).toMatchObject({ fresh: false, updatedAt: tunis(DAY, '05:30').toISOString() });
    expect(await alerts.sweep(tunis(DAY, '18:00'))).toEqual({ alerts: 0, permits: 0 });
    const q = new URLSearchParams({ siteId: String(south._id), type: 'lifting', from: tunis(NEXT, '08:00').toISOString(), to: tunis(NEXT, '10:00').toISOString() });
    expect((await get('sami', `/weather/check?${q}`)).body).toMatchObject({ known: false, risks: [], better: null });
  });

  // ---------- permis ----------

  const permit = (who: string, body: object = {}) => http().post('/permits').set(as(who)).send({
    type: 'height', title: 'Réparer le garde-corps', siteId: String(south._id), place: 'Derrick 2', startAt: tunis(DAY, '09:00').toISOString(), endAt: tunis(DAY, '12:00').toISOString(), workers: ['Ali'], ...body,
  }).expect(201).then((r) => r.body);

  it('flags permits in the wind, warns their owners and finds a safer time', async () => {
    t.weather.hour = (p, _at, h, d) => (near(p, south) && d === DAY && h >= 8 && h < 18 ? { gust: 58 } : {});
    await get('sami', '/weather');
    const p = await permit('sami');
    expect(p.weather).toMatchObject([{ hazard: 'wind', effect: 'stop', level: 2, peak: 58, from: tunis(DAY, '09:00').toISOString(), to: tunis(DAY, '12:00').toISOString() }]);
    expect((await permit('sami', { type: 'excavation', title: 'Tranchée du pipeline' })).weather).toEqual([]);
    expect(await alerts.sweep(tunis(DAY, '05:40'))).toEqual({ alerts: 1, permits: 1 });
    expect((await inbox('sami')).find((n) => n.kind === 'weather_permit')).toMatchObject({ title: 'À ne pas faire de 9 h à 12 h : Réparer le garde-corps', targetId: p.id });
    expect((await inbox('karim')).filter((n) => n.kind === 'weather_permit')).toHaveLength(1);
    expect((await inbox('loin')).filter((n) => n.kind === 'weather_permit')).toHaveLength(0);
    expect((await alerts.sweep(tunis(DAY, '05:45'))).permits).toBe(0);

    const q = new URLSearchParams({ siteId: String(south._id), type: 'height', from: p.startAt, to: p.endAt });
    const c = (await get('karim', `/weather/check?${q}`).expect(200)).body;
    expect(c).toMatchObject({ known: true, risks: [{ hazard: 'wind' }], better: { from: tunis(DAY, '18:00').toISOString(), to: tunis(DAY, '21:00').toISOString(), clear: true } });
    expect((await get('karim', `/weather/sites/${south._id}`)).body.permits).toMatchObject([{ id: p.id, canMove: true }]);

    const moved = (await http().post(`/permits/${p.id}/reschedule`).set(as('karim')).send({ startAt: c.better.from, endAt: c.better.to, comment: 'Vent' }).expect(200)).body;
    expect(moved).toMatchObject({ startAt: c.better.from, status: 'requested', weather: [] });
    expect(moved.events.at(-1)).toMatchObject({ event: 'rescheduled', comment: '15/07 09:00 – 12:00 → 15/07 18:00 – 21:00 · Vent' });
    expect((await inbox('sami'))[0].title).toBe('Nouveaux horaires : Réparer le garde-corps');
  });

  it('moves a permit without bypassing the signatures', async () => {
    const later = { startAt: tunis(DAY, '14:00').toISOString(), endAt: tunis(DAY, '16:00').toISOString() };
    const move = (who: string, id: string, body: object = later) => http().post(`/permits/${id}/reschedule`).set(as(who)).send(body);
    const p = await permit('sami', { type: 'hot_work', title: 'Souder la bride' });
    await move('amira', p.id).expect(403);
    await move('sami', p.id).expect(200); // pas encore signé : le demandeur change d'heure
    await move('sami', p.id).expect(400); // mêmes horaires
    await move('karim', p.id, { startAt: later.endAt, endAt: later.startAt }).expect(400);
    await http().post(`/permits/${p.id}/approve`).set(as('karim')).send({}).expect(200);
    await http().post(`/permits/${p.id}/approve`).set(as('hse')).send({}).expect(200);
    const evening = { startAt: tunis(DAY, '17:00').toISOString(), endAt: tunis(DAY, '19:00').toISOString() };
    await move('sami', p.id, evening).expect(403); // signé : il ne le déplace plus lui-même
    const again = (await move('karim', p.id, evening).expect(200)).body;
    expect(again).toMatchObject({ status: 'hse_review', waitingFor: 'hse', supervisor: { fullName: 'karim' }, hse: null });
    await http().post(`/permits/${p.id}/approve`).set(as('hse')).send({}).expect(200);
    expect((await move('hse', p.id, later).expect(200)).body.status).toBe('approved');
    // Un travail qui gêne à ce moment-là doit être coordonné.
    await permit('sami', { type: 'lifting', title: 'Lever la pompe', startAt: evening.startAt, endAt: evening.endAt });
    expect((await move('hse', p.id, evening).expect(400)).body.message).toMatch('incompatibles');
    await move('hse', p.id, { ...evening, comment: 'Zones séparées' }).expect(200);
  });

  it('uses the wind limit chosen by the administrator', async () => {
    t.weather.hour = () => ({ gust: 40 });
    const level = async () => (await get('sami', '/weather')).body.sites[0].days[0].level;
    expect(await level()).toBe(0);
    await http().patch('/settings').set(as('admin')).send({ windLimit: 80 }).expect(400);
    expect((await http().patch('/settings').set(as('admin')).send({ windLimit: 36 }).expect(200)).body.windLimit).toBe(36);
    expect(await level()).toBe(2);
  });

  // ---------- signalements ----------

  const until = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 100 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10)); };
  const report = (body: object = {}) => http().post('/incidents').set(as('sami')).send({ title: 'Malaise au soleil', siteId: String(south._id), submit: true, ...body }).expect(201).then((r) => r.body);
  const weatherOf = async (id: string) => (await get('sami', `/incidents/${id}`)).body.weather;

  it('keeps the weather of the moment with each report', async () => {
    heat(43);
    clock(tunis(DAY, '14:20'));
    await login('sami');
    const a = await report({ occurredAt: tunis(DAY, '13:10').toISOString() });
    await until(async () => !!(await weatherOf(a.id)));
    expect(await weatherOf(a.id)).toMatchObject({ temp: 43, heat: 3, windLevel: 0, work: { moderate: 0 }, at: tunis(DAY, '13:00').toISOString() });
    // Position du téléphone plutôt que celle du site.
    const b = await report({ location: { lat: coast.lat, lng: coast.lng } });
    await until(async () => !!(await weatherOf(b.id)));
    expect(await weatherOf(b.id)).toMatchObject({ temp: 24, heat: 0 });
  });

  it('fills in the weather later when the network was down, and gives up after three empty answers', async () => {
    t.weather.fail = true;
    const a = await report();
    await new Promise((r) => setTimeout(r, 20));
    expect(await weatherOf(a.id)).toBeNull();
    t.weather.fail = false;
    expect(await app.get(IncidentsService).fillWeather()).toBe(1);
    expect(await weatherOf(a.id)).toMatchObject({ temp: 24 });
    const past = t.weather.past.bind(t.weather);
    t.weather.past = async (...x) => { await past(...x); return [[]]; };
    const b = await report({ occurredAt: tunis('2026-07-01', '10:00').toISOString() });
    await until(async () => t.models.incidents.docs.at(-1).weatherTries === 1);
    for (let i = 0; i < 4; i++) await app.get(IncidentsService).fillWeather();
    expect(t.models.incidents.docs.at(-1).weatherTries).toBe(3);
    expect(await weatherOf(b.id)).toBeNull();
  });

  it('compares reports with heat per 100 days, not by number alone', async () => {
    t.weather.maxOf = (p, d) => (near(p, south) ? (d >= '2026-07-01' ? 42 : 25) : 25);
    await alerts.keepHistory();
    await alerts.keepHistory();
    expect(t.models.weatherHistories.docs).toHaveLength(t.models.sites.docs.length);
    expect(t.models.weatherHistories.docs[0].days).toHaveLength(729); // une seule fois chaque jour
    for (const d of ['2026-07-02', '2026-07-03', '2026-05-10']) await report({ occurredAt: tunis(d, '11:00').toISOString() });
    const c = (await get('hse', '/weather/heat?months=3').expect(200)).body;
    expect(c.unknown).toBe(0);
    const [mild, hot] = [c.bands[1], c.bands[4]];
    expect(mild).toMatchObject({ from: 20, to: 30, incidents: 1 });
    expect(hot).toMatchObject({ from: 40, to: null, incidents: 2, days: 13, per100Days: 15.4 });
    expect(mild.per100Days).toBeLessThan(3);
    // Un inspecteur ne compte que ses signalements.
    expect((await get('amira', '/weather/heat?months=3')).body.bands.every((b: any) => !b.incidents)).toBe(true);
  });

  // ---------- essai ----------

  it('replays a real past day for an hour, clearly marked, without touching real reports', async () => {
    clock(tunis('2026-12-29', '22:10'));
    await login('sami', 'hse');
    heat(47, 10, 18, '2026-07-26');
    const replay = (who: string, day: string) => http().post('/weather/replay').set(as(who)).send({ day });
    await replay('sami', '2026-07-26').expect(403);
    await replay('hse', '2026-12-25').expect(400);
    await replay('hse', '26/07/2026').expect(400);
    const r = (await replay('hse', '2026-07-26').expect(200)).body;
    expect(r).toMatchObject({ replay: { day: '2026-07-26' }, sent: { alerts: 1 } });
    // Le soir, l'essai montre quand même toute la journée.
    expect((await inbox('sami'))[0]).toMatchObject({ kind: 'weather_test', title: 'ESSAI · Chaleur dangereuse · El Borma, de 10 h à 18 h' });
    expect((await get('sami', '/weather')).body).toMatchObject({ replay: { day: '2026-07-26' }, sites: expect.any(Array) });
    const a = await report();
    await until(async () => !!(await weatherOf(a.id)));
    expect((await weatherOf(a.id)).temp).toBe(24); // vraie météo du soir
    expect((await alerts.sweep()).alerts).toBe(0);
    await replay('hse', '2026-07-26').expect(200); // un nouvel essai prévient à nouveau
    expect((await inbox('sami')).filter((n) => n.kind === 'weather_test')).toHaveLength(2);
    clock(tunis('2026-12-29', '23:15'));
    await login('sami', 'hse');
    expect((await get('sami', '/weather')).body.replay).toBeNull();
    await http().delete('/weather/replay').set(as('hse')).expect(204);
    expect((await get('sami', '/weather')).body.sites[0].days[0].level).toBe(0);
  });
});
