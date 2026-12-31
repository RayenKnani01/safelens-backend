import { INestApplication } from '@nestjs/common';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { EmergenciesService, MAX_REMINDERS, REMIND_EVERY_MS } from '../src/emergencies/emergencies.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@2026';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('Emergencies', () => {
  let app: INestApplication;
  let models: Awaited<ReturnType<typeof createTestApp>>['models'];
  let ntfy: Server;
  let rung: any[];
  let site: any, other: any;
  const ids: Record<string, string> = {}, tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const post = (who: string, path: string, body: object = {}) => http().post(`/emergencies${path}`).set(as(who)).send(body);
  const inbox = async (who: string) => (await http().get('/notifications').set(as(who)).expect(200)).body.items as any[];
  const sos = (who = 'sami', extra: object = {}) => post(who, '', { type: 'sos', lat: site.lat, lng: site.lng, accuracy: 12, ...extra }).expect(201).then((r) => r.body);
  const status = (e: any, who: string) => e.people.find((p: any) => p.user.id === ids[who])?.status;

  beforeEach(async () => {
    rung = [];
    ntfy = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c)).on('end', () => { rung.push(JSON.parse(body)); res.end('{}'); });
    });
    await new Promise<void>((r) => ntfy.listen(0, '127.0.0.1', r));
    process.env.NTFY_URL = `http://127.0.0.1:${(ntfy.address() as AddressInfo).port}`;
    ({ app, models } = await createTestApp());
    const located = models.sites.docs.filter((s: any) => s.lat != null).sort((a: any, b: any) => a.lat - b.lat);
    [site, other] = [located[0], located[located.length - 1]]; // le plus au sud et le plus au nord
    for (const [name, role, sites] of [
      ['sami', Role.Inspector, [site]], ['amira', Role.Inspector, [site, other]], ['karim', Role.Supervisor, [site]],
      ['loin', Role.Inspector, [other]], ['hse', Role.HseManager, []], ['direction', Role.Viewer, []], ['admin', Role.Admin, []],
    ] as [string, Role, any[]][]) {
      const u = await app.get(UsersService).create({ fullName: name, email: `${name}@test.tn`, password: PASSWORD, role, siteIds: sites.map((s) => String(s._id)) });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(async () => {
    delete process.env.NTFY_URL;
    await app.close();
    await new Promise((r) => ntfy.close(r));
  });

  it('warns the whole site with the position, and calls the roll', async () => {
    const e = await sos();
    expect(e).toMatchObject({ siteName: site.name, type: 'sos', drill: false, active: true, position: { lat: site.lat, lng: site.lng, accuracy: 12 }, counts: { help: 1, waiting: 2, total: 3 }, mine: 'help' });
    expect(e.reference).toMatch(/^URG-\d{4}-0001$/);
    expect(e.people[0].user.fullName).toBe('sami'); // qui a besoin d'aide est en tête
    for (const who of ['amira', 'karim', 'hse']) expect((await inbox(who))[0]).toMatchObject({ kind: 'emergency_started', title: `SOS · ${site.name} : sami a besoin d’aide`, targetId: e.id });
    for (const who of ['sami', 'loin', 'direction']) expect(await inbox(who)).toEqual([]);

    await post('amira', `/${e.id}/answer`, { status: 'safe', note: 'au portail' }).expect(200);
    await post('amira', `/${e.id}/position`, { lat: site.lat, lng: site.lng }).expect(200);
    const seen = async (who: string) => (await http().get(`/emergencies/${e.id}`).set(as(who))).body.people.filter((p: any) => p.position).map((p: any) => p.user.fullName);
    expect(await seen('sami')).toEqual(['sami']); // la position d'une personne en sécurité reste aux responsables
    expect(await seen('karim')).toEqual(['sami', 'amira']);
    const after = (await post('karim', `/${e.id}/answer`, { status: 'away' }).expect(200)).body;
    expect(after.counts).toEqual({ help: 1, waiting: 0, safe: 1, away: 1, total: 3 });
    expect(after.completeAfter).toBeGreaterThanOrEqual(0);
  });

  it('is only visible to people of the site, the HSE manager, the administrator and the management', async () => {
    const e = await sos();
    for (const who of ['sami', 'amira', 'karim', 'hse', 'direction', 'admin']) expect((await http().get('/emergencies/active').set(as(who)).expect(200)).body).toHaveLength(1);
    expect((await http().get('/emergencies/active').set(as('loin')).expect(200)).body).toEqual([]);
    await http().get(`/emergencies/${e.id}`).set(as('loin')).expect(404);
    await post('loin', `/${e.id}/answer`, { status: 'safe' }).expect(404);
    await post('direction', '', { type: 'sos', siteId: String(site._id) }).expect(403);
    await http().get('/emergencies/active').expect(401);
  });

  it('finds the site from the position, then from the only site, and asks otherwise', async () => {
    expect((await sos('loin')).siteName).toBe(site.name); // en visite sur un site où il ne travaille pas
    await post('hse', `/${(await http().get('/emergencies/active').set(as('hse'))).body[0].id}/close`, { outcome: 'false_alarm' }).expect(200);
    expect((await post('sami', '', { type: 'sos' }).expect(201)).body).toMatchObject({ siteName: site.name, position: null });
    expect((await post('amira', '', { type: 'sos' }).expect(400)).body.code).toBe('site_needed');
    expect((await post('amira', '', { type: 'sos', lat: 48.85, lng: 2.35 }).expect(400)).body.code).toBe('site_needed'); // loin de tout site
    await post('sami', '', { type: 'sos', lat: 95, lng: 2 }).expect(400);
    await post('sami', '', { type: 'sos', lat: 33 }).expect(400);
  });

  it('does not create a second alert: same phone retrying, or a second person calling for help', async () => {
    const a = await sos('sami', { clientUuid: uuid(1) });
    expect((await sos('sami', { clientUuid: uuid(1) })).id).toBe(a.id);
    const b = await sos('amira', { message: 'moi aussi' });
    expect(b.id).toBe(a.id);
    expect(b.counts).toMatchObject({ help: 2, waiting: 1 });
    expect((await inbox('karim'))[0]).toMatchObject({ kind: 'emergency_help', title: 'amira a besoin d’aide' });
    const c = await sos('loin'); // de passage : il entre dans l'appel
    expect(c.counts.total).toBe(4);
    expect(status(c, 'loin')).toBe('help');
    expect(models.emergencies.docs).toHaveLength(1);
  });

  it('keeps every answer when everyone answers at the same moment', async () => {
    const e = await sos();
    const doc = models.emergencies.docs[0];
    const save = doc.save;
    let clashes = 4;
    doc.save = async () => {
      if (clashes-- > 0) throw Object.assign(new Error('No matching document'), { name: 'VersionError' });
      return save();
    };
    const [x] = await Promise.all([post('amira', `/${e.id}/answer`, { status: 'safe' }), post('karim', `/${e.id}/answer`, { status: 'safe' })]);
    expect(x.status).toBe(200);
    expect((await http().get(`/emergencies/${e.id}`).set(as('hse'))).body.counts).toMatchObject({ safe: 2, waiting: 0 });
  });

  it('lets a manager answer for someone, and nobody else', async () => {
    const e = await sos();
    await post('amira', `/${e.id}/people/${ids.karim}`, { status: 'safe' }).expect(403);
    const d = (await post('karim', `/${e.id}/people/${ids.amira}`, { status: 'safe', note: 'vue au portail' }).expect(200)).body;
    expect(d.people.find((p: any) => p.user.id === ids.amira)).toMatchObject({ status: 'safe', by: { fullName: 'karim' }, note: 'vue au portail', reachable: false });
    await post('karim', `/${e.id}/people/${ids.loin}`, { status: 'safe' }).expect(404);
    expect((await http().get(`/emergencies/${e.id}`).set(as('amira'))).body.people[0].reachable).toBeNull(); // réservé aux responsables
  });

  it('reminds only the missing people, five times at most', async () => {
    const e = await sos();
    await post('amira', `/${e.id}/answer`, { status: 'safe' }).expect(200);
    const s = app.get(EmergenciesService);
    let t = Date.now();
    expect(await s.sweep(new Date(t + 60_000))).toBe(0);
    for (let i = 0; i < MAX_REMINDERS + 2; i++) await s.sweep(new Date((t += REMIND_EVERY_MS + 1000)));
    expect((await inbox('karim')).filter((n) => n.kind === 'emergency_reminder')).toHaveLength(MAX_REMINDERS);
    expect((await inbox('amira')).filter((n) => n.kind === 'emergency_reminder')).toHaveLength(0);
    await post('sami', `/${e.id}/remind`).expect(403);
  });

  it('rings the phone even if the app is open, without a name or a place', async () => {
    await http().post('/notifications/phone').set(as('amira')).send({ enabled: true }).expect(200);
    await http().get('/notifications?app=1').set(as('amira')).expect(200);
    await sos();
    for (let i = 0; i < 100 && !rung.length; i++) await new Promise((r) => setTimeout(r, 10));
    expect(rung).toHaveLength(1);
    expect(rung[0]).toMatchObject({ title: 'URGENCE sur votre site', priority: 5, click: 'safelens://emergency', tags: ['rotating_light'] });
    expect(JSON.stringify(rung[0])).not.toMatch(new RegExp(`sami|${site.name}|${site.lat}`));
  });

  it('closes with a reason if someone is missing, and forgets where people were', async () => {
    const e = await sos();
    await post('amira', `/${e.id}/answer`, { status: 'safe', lat: site.lat, lng: site.lng }).expect(200);
    await post('amira', `/${e.id}/close`, { outcome: 'resolved', comment: 'terminé' }).expect(403);
    expect((await post('karim', `/${e.id}/close`, { outcome: 'resolved' }).expect(400)).body.code).toBe('people_missing');
    const d = (await post('karim', `/${e.id}/close`, { outcome: 'resolved', comment: 'Sami évacué, karim présent' }).expect(200)).body;
    expect(d).toMatchObject({ active: false, outcome: 'resolved', closedBy: { fullName: 'karim' }, position: { lat: site.lat } });
    expect(d.people.every((p: any) => p.position === null)).toBe(true);
    expect((await inbox('sami'))[0]).toMatchObject({ kind: 'emergency_ended', title: `Urgence terminée · ${site.name}` });
    await post('amira', `/${e.id}/answer`, { status: 'help' }).expect(409);
    expect((await http().get('/emergencies/active').set(as('sami'))).body).toEqual([]);
    expect((await http().get('/emergencies').set(as('sami'))).body).toHaveLength(1);
  });

  it('lets the author say it was a false alarm, not that it is over', async () => {
    const e = await sos();
    expect(e.can).toEqual({ lead: false, falseAlarm: true });
    await post('sami', `/${e.id}/close`, { outcome: 'resolved', comment: 'tout va bien' }).expect(403);
    expect((await post('sami', `/${e.id}/close`, { outcome: 'false_alarm' }).expect(200)).body.outcome).toBe('false_alarm');
  });

  it('runs a drill, announced as such, that a real SOS interrupts', async () => {
    await post('sami', '', { type: 'evacuation', siteId: String(site._id), drill: true }).expect(403);
    await post('sami', '', { type: 'sos', siteId: String(site._id), drill: true }).expect(403);
    const d = (await post('karim', '', { type: 'evacuation', siteId: String(site._id), drill: true }).expect(201)).body;
    expect(d).toMatchObject({ type: 'evacuation', counts: { waiting: 3, help: 0 } });
    expect((await inbox('sami'))[0]).toMatchObject({ kind: 'emergency_drill', title: `EXERCICE · ${site.name} : répondez à l’appel` });
    await post('hse', '', { type: 'evacuation', siteId: String(site._id), drill: true }).expect(409);
    const real = await sos('amira', { kind: 'gas' });
    expect(real.id).not.toBe(d.id);
    expect(real).toMatchObject({ drill: false, kind: 'gas' });
    expect((await http().get(`/emergencies/${d.id}`).set(as('hse'))).body).toMatchObject({ active: false, outcome: 'interrupted' });
    await post('karim', '', { type: 'evacuation', siteId: String(site._id), drill: true }).expect(409);
  });

  it('turns an SOS into an evacuation and calls everyone again', async () => {
    const e = await sos();
    expect(e.evacuate).toBe(false);
    await post('amira', `/${e.id}/answer`, { status: 'safe' }).expect(200);
    await post('amira', '', { type: 'evacuation', siteId: String(site._id) }).expect(403);
    const d = (await post('karim', '', { type: 'evacuation', siteId: String(site._id), kind: 'fire' }).expect(201)).body;
    expect(d).toMatchObject({ id: e.id, type: 'sos', evacuate: true, kind: 'fire', counts: { help: 1, waiting: 2, safe: 0 } });
    expect((await inbox('amira'))[0]).toMatchObject({ title: `URGENCE · ${site.name} : évacuez` });
    // Un second responsable ne relance pas tout : il précise.
    const again = (await post('hse', '', { type: 'evacuation', siteId: String(site._id), message: 'sortir par le nord' }).expect(201)).body;
    expect(again).toMatchObject({ id: e.id, message: 'sortir par le nord', kind: 'fire' });
    expect(again.events.filter((x: any) => x.event === 'evacuation')).toHaveLength(1);
  });

  it('says which exits to avoid, at the start and later, and always leaves one', async () => {
    const [a, b] = [{ kind: 'exit', label: 'Portail nord', x: 0.1, y: 0.2 }, { kind: 'exit', label: 'Portail sud', x: 0.8, y: 0.9 }];
    await models.sites.updateOne({ _id: site._id }, { $set: { markers: [a, b, { kind: 'extinguisher', label: 'Bac 3', x: 0.5, y: 0.5 }] } }).exec();
    const at = ({ x, y }: { x: number; y: number }) => ({ x, y });
    const start = (avoid: object[]) => post('karim', '', { type: 'evacuation', siteId: String(site._id), avoid });
    expect((await start([at(a), at(b)]).expect(400)).body.message).toBe('Laissez au moins une issue de secours');
    await start([{ x: 2, y: 0 }]).expect(400);

    // Une issue disparue du plan ne retarde pas une évacuation.
    const e = (await start([at(b), { x: 0.3, y: 0.3 }]).expect(201)).body;
    expect(e.avoid).toEqual([{ label: 'Portail sud', x: 0.8, y: 0.9 }]);
    expect((await inbox('sami'))[0].body).toContain('N’utilisez pas : Portail sud');
    expect((await http().get('/emergencies/active').set(as('sami'))).body[0].avoid).toHaveLength(1);

    await post('sami', `/${e.id}/details`, { avoid: [at(a)] }).expect(403);
    await post('karim', `/${e.id}/details`, { avoid: [{ x: 0.3, y: 0.3 }] }).expect(400);
    const d = (await post('karim', `/${e.id}/details`, { avoid: [at(a)] }).expect(200)).body;
    expect(d.avoid.map((x: any) => x.label)).toEqual(['Portail nord']);
    expect(d.events[d.events.length - 1]).toMatchObject({ event: 'exits', comment: 'N’utilisez pas : Portail nord' });
    expect((await inbox('sami'))[0]).toMatchObject({ title: `URGENCE · ${site.name} : les issues ont changé`, body: 'N’utilisez pas : Portail nord' });

    const count = (await inbox('sami')).length;
    await post('karim', `/${e.id}/details`, { avoid: [at(a)] }).expect(200); // rien de neuf : personne n'est dérangé
    expect(await inbox('sami')).toHaveLength(count);
    expect((await post('karim', `/${e.id}/details`, { avoid: [] }).expect(200)).body.avoid).toEqual([]);
    expect((await inbox('sami'))[0].body).toBe('Toutes les issues sont ouvertes');
  });

  it('adds the kind of danger and a better position afterwards', async () => {
    const e = await sos();
    await post('amira', `/${e.id}/details`, { kind: 'fire' }).expect(403);
    const d = (await post('sami', `/${e.id}/details`, { kind: 'fire', message: 'bac 3' }).expect(200)).body;
    expect(d).toMatchObject({ kind: 'fire', message: 'bac 3' });
    expect((await inbox('amira'))[0].title).toBe(`URGENCE · ${site.name} : feu`);
    const m = (await post('sami', `/${e.id}/position`, { lat: 31.5, lng: 9.5, accuracy: 5 }).expect(200)).body;
    expect(m.position).toMatchObject({ lat: 31.5, lng: 9.5, accuracy: 5 });
    await post('sami', `/${e.id}/position`, {}).expect(400);
  });

  it('prepares each site: who is called, which phones ring, assembly point and phone number', async () => {
    await http().post('/notifications/phone').set(as('sami')).send({ enabled: true }).expect(200);
    const mine = (await http().get('/emergencies/sites').set(as('karim')).expect(200)).body;
    expect(mine.map((s: any) => s.siteName)).toEqual([site.name]);
    expect(mine[0].people.map((p: any) => [p.user.fullName, p.reachable]).sort()).toEqual([['amira', false], ['karim', false], ['sami', true]]);
    await http().get('/emergencies/sites').set(as('sami')).expect(403);
    const patch = (who: string, id: any, body: object) => http().patch(`/emergencies/sites/${id}`).set(as(who)).send(body);
    await patch('karim', site._id, { assemblyPoint: 'Parking nord', emergencyPhone: '75 123 456' }).expect(200);
    await patch('karim', other._id, { assemblyPoint: 'x' }).expect(403);
    await patch('karim', site._id, { emergencyPhone: 'appelez-moi' }).expect(400);
    expect((await http().get('/sites').set(as('sami'))).body.find((s: any) => s.name === site.name)).toMatchObject({ assemblyPoint: 'Parking nord', emergencyPhone: '75 123 456' });
    expect(await sos()).toMatchObject({ assemblyPoint: 'Parking nord', emergencyPhone: '75 123 456' });
  });
});
