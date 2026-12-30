import { INestApplication } from '@nestjs/common';
import { readFileSync } from 'fs';
import { Types } from 'mongoose';
import { join } from 'path';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { SCORE_RULES, scoreMonth, MonthFacts } from '../src/site-board/site-score';
import { SiteBoardService } from '../src/site-board/site-board.service';
import { SitesService } from '../src/sites/sites.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp, FakeWeather } from './test-app';

const PASSWORD = 'Secret@123';
const HOUR = 3_600_000, DAY = 24 * HOUR;
const PLAN = readFileSync(join(__dirname, 'files/portrait-texte.png'));
const PHOTO = readFileSync(join(__dirname, 'files/portrait-gps.jpg'));

describe('gestion des sites', () => {
  let app: INestApplication;
  let models: Awaited<ReturnType<typeof createTestApp>>['models'];
  let weather: FakeWeather;
  let site: string, other: string;
  const tokens: Record<string, string> = {}, ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const get = async (who: string, path: string, code = 200) => (await http().get(`/sites${path}`).set(as(who)).expect(code)).body;
  const post = (who: string, path: string, body: object = {}) => http().post(`/sites${path}`).set(as(who)).send(body);
  const zone = async (name: string, kind = 'well', on = site) => (await post('admin', `/${on}/zones`, { name, kind }).expect(201)).body.zones.find((z: any) => z.name === name).id as string;
  const report = (who: string, body: object) => http().post('/incidents').set(as(who)).send({ title: 'Fuite sur la vanne', submit: true, ...body });

  beforeEach(async () => {
    ({ app, models, weather } = await createTestApp());
    [site, other] = models.sites.docs.slice(0, 2).map((s) => String(s._id));
    for (const [name, role, siteIds] of [
      ['admin', Role.Admin, []], ['hse', Role.HseManager, []], ['sup', Role.Supervisor, [site]], ['farsup', Role.Supervisor, [other]], ['insp', Role.Inspector, [site]], ['stranger', Role.Inspector, [other]], ['viewer', Role.Viewer, []],
    ] as [string, Role, string[]][]) {
      const u = await app.get(UsersService).create({ fullName: `${name} Test`, email: `${name}@test.tn`, password: PASSWORD, role, siteIds });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(() => app.close());

  const laarich = { name: 'Champ de Laarich', code: 'lar', kind: 'field', location: 'Tataouine', lat: 31.42, lng: 9.31 };

  describe('fiche', () => {
    it('ajoute un site, visible partout tout de suite, et réservé à l’administrateur', async () => {
      weather.enabled = true;
      const s = (await post('admin', '', laarich).expect(201)).body;
      expect(s).toMatchObject({ name: 'Champ de Laarich', code: 'LAR', approximate: false, active: true, zones: [], plan: null, can: { manage: true, edit: true } });
      expect((await http().get('/sites').set(as('insp'))).body.map((x: any) => x.name)).toContain('Champ de Laarich');
      expect((await app.get(SitesService).matchText('fuite de gaz à laarich'))?.id).toBe(s.id); // reconnu dans les notes vocales
      for (let i = 0; i < 50 && !weather.calls; i++) await new Promise((r) => setTimeout(r, 5));
      expect((await http().get(`/weather/sites/${s.id}`).set(as('admin')).expect(200)).body.now).not.toBeNull();
      for (const who of ['hse', 'sup', 'insp', 'viewer']) await post(who, '', { ...laarich, name: 'Autre site' }).expect(403);
    });

    it('refuse un doublon et une position hors de Tunisie', async () => {
      await post('admin', '', laarich).expect(201);
      expect((await post('admin', '', { ...laarich, name: 'champ de  LAARICH', code: 'ZZZ' }).expect(409)).body.message).toContain('existe déjà');
      expect((await post('admin', '', { ...laarich, name: 'Champ de Baguel' }).expect(409)).body.message).toContain('LAR');
      const swapped = await post('admin', '', { ...laarich, name: 'Inversé', code: 'INV', lat: 9.31, lng: 31.42 }).expect(400);
      expect(JSON.stringify(swapped.body.message)).toContain('pas en Tunisie');
      await post('admin', '', { ...laarich, name: 'x' }).expect(400);
      await http().patch(`/sites/${site}`).set(as('admin')).send({ lat: 32 }).expect(400); // l'une sans l'autre
    });

    it('modifie sans toucher au reste, et ne recrée pas l’ancien nom au redémarrage', async () => {
      const before = models.sites.docs.length, old = await get('admin', `/${site}`);
      const s = (await http().patch(`/sites/${site}`).set(as('admin')).send({ name: 'El Borma Nord', operator: '', lat: 31.71, lng: 9.2 }).expect(200)).body;
      expect(s).toMatchObject({ name: 'El Borma Nord', operator: null, code: old.code, location: old.location, lat: 31.71, approximate: false });
      await app.get(SitesService).onApplicationBootstrap();
      expect(models.sites.docs).toHaveLength(before);
      await http().patch(`/sites/${site}`).set(as('sup')).send({ name: 'Non' }).expect(403);
      await http().patch('/sites/123').set(as('admin')).send({ name: 'Rien' }).expect(404);
    });
  });

  describe('fermeture', () => {
    it('refuse tant que des gens y travaillent, puis garde l’historique', async () => {
      const inc = (await report('insp', { siteId: site }).expect(201)).body;
      const permit = (await http().post('/permits').set(as('insp')).send({ type: 'height', title: 'Peinture du bac', siteId: site, place: 'Bac T-1', startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() + 5 * HOUR), workers: ['Ali'] }).expect(201)).body;
      await models.schedules.create({ siteId: new Types.ObjectId(site), active: true } as any);
      expect(await get('admin', `/${site}/closing`)).toEqual({ emergency: false, permits: 1, openIncidents: 1, openActions: 0, inspections: 0, schedules: 1, people: 2 });
      expect((await post('admin', `/${site}/close`, { reason: 'Champ épuisé' }).expect(409)).body.message).toContain('1 permis en cours');
      await http().post(`/permits/${permit.id}/cancel`).set(as('insp')).send({}).expect(200);
      await http().post('/emergencies').set(as('sup')).send({ type: 'evacuation', drill: true, siteId: site }).expect(201);
      expect((await post('admin', `/${site}/close`, { reason: 'Champ épuisé' }).expect(409)).body.message).toContain('exercice');
      models.emergencies.docs.forEach((e: any) => { e.active = false; });
      await post('hse', `/${site}/close`, { reason: 'Champ épuisé' }).expect(403);
      await post('admin', `/${site}/close`, {}).expect(400);
      const s = (await post('admin', `/${site}/close`, { reason: 'Champ épuisé' }).expect(200)).body;
      expect(s).toMatchObject({ active: false, closedReason: 'Champ épuisé', can: { edit: false } });

      // Disparu des choix, présent dans l'historique.
      expect((await http().get('/sites').set(as('sup'))).body.some((x: any) => x.id === site)).toBe(false);
      expect((await http().get('/sites?all=1').set(as('viewer'))).body.at(-1)).toMatchObject({ id: site, active: false });
      expect((await http().get('/sites?all=1').set(as('insp'))).body.some((x: any) => x.id === site)).toBe(false);
      expect((await http().get(`/incidents/${inc.id}`).set(as('sup'))).body.siteName).toBe(s.name);
      expect((await get('sup', `/${site}/overview`)).incidents.open).toBe(1);
      expect(models.schedules.docs[0].active).toBe(false);
      await post('admin', `/${site}/close`, { reason: 'encore' }).expect(409);
      await post('admin', `/${site}/zones`, { name: 'Puits 1', kind: 'well' }).expect(409);

      // Écrit avant la fermeture, envoyé après, faute de réseau : accepté.
      await report('insp', { siteId: site, occurredAt: new Date(Date.now() - DAY) }).expect(201);
      await report('insp', { siteId: site, occurredAt: new Date(Date.now() + 1000) }).expect(400);
      // Le superviseur garde ce seul site : il ne devient pas responsable de tous les autres.
      await http().patch(`/users/${ids.sup}`).set(as('admin')).send({ siteIds: [site, other] }).expect(200);

      expect((await post('admin', `/${site}/reopen`).expect(200)).body).toMatchObject({ active: true, closedAt: null, closedReason: '' });
      await report('insp', { siteId: site }).expect(201);
    });
  });

  describe('zones', () => {
    it('se choisissent dans un signalement et un permis, et restent lisibles une fois retirées', async () => {
      const well = await zone('Puits EB-12'), tank = await zone('Bac de stockage', 'tank'), far = await zone('Atelier', 'workshop', other);
      expect((await http().get('/sites').set(as('insp'))).body.find((s: any) => s.id === site).zones.map((z: any) => z.name)).toEqual(['Bac de stockage', 'Puits EB-12']);
      const inc = (await report('insp', { siteId: site, zoneId: well }).expect(201)).body;
      expect(inc).toMatchObject({ zoneId: well, zoneName: 'Puits EB-12' });
      expect((await report('insp', { siteId: site, zoneId: far }).expect(400)).body.message).toBe('Zone inconnue sur ce site');
      await report('insp', { zoneId: well }).expect(400);
      const p = (await http().post('/permits').set(as('insp')).send({ type: 'height', title: 'Peinture du bac', siteId: site, zoneId: tank, place: 'Échelle nord', startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() + 5 * HOUR), workers: ['Ali'] }).expect(201)).body;
      expect(p).toMatchObject({ zoneId: tank, zoneName: 'Bac de stockage', place: 'Échelle nord' });
      expect((await http().get('/notifications').set(as('sup'))).body.items.some((n: any) => n.body.includes('Bac de stockage · Échelle nord'))).toBe(true);

      await http().delete(`/sites/${site}/zones/${well}`).set(as('sup')).expect(200);
      expect((await get('insp', `/${site}`)).zones.map((z: any) => z.name)).toEqual(['Bac de stockage']);
      expect((await http().get(`/incidents/${inc.id}`).set(as('insp'))).body.zoneName).toBe('Puits EB-12');
      await report('insp', { siteId: site, zoneId: well }).expect(201); // téléphone resté sans réseau
      expect((await http().get(`/incidents?zoneId=${well}`).set(as('hse'))).body.total).toBe(2);
      expect(await zone('puits eb 12')).toBe(well); // recréée : la même
    });

    it('un autre site efface la zone ; un brouillon la change ou l’enlève', async () => {
      const well = await zone('Puits EB-12'), far = await zone('Atelier', 'workshop', other);
      const d = (await http().post('/incidents').set(as('insp')).send({ title: 'Brouillon', siteId: site, zoneId: well }).expect(201)).body;
      const patch = async (body: object, code = 200) => (await http().patch(`/incidents/${d.id}`).set(as('insp')).send(body).expect(code)).body;
      expect((await patch({ title: 'Brouillon 2' })).zoneId).toBe(well);
      expect((await patch({ siteId: other })).zoneId).toBeNull();
      expect((await patch({ zoneId: far })).zoneName).toBe('Atelier');
      await patch({ zoneId: well }, 400);
      expect((await patch({ zoneId: null })).zoneId).toBeNull();
    });

    it('un responsable du site la précise après l’envoi, même sur un ancien rapport', async () => {
      const well = await zone('Puits EB-12'), far = await zone('Atelier', 'workshop', other);
      const i = (await report('insp', { siteId: site }).expect(201)).body;
      const set = (who: string, zoneId: string | null) => http().patch(`/incidents/${i.id}/zone`).set(as(who)).send({ zoneId });
      expect(i.canSetZone).toBe(false);
      await set('insp', well).expect(403);
      expect((await set('sup', well).expect(200)).body).toMatchObject({ zoneId: well, zoneName: 'Puits EB-12', canSetZone: true, title: 'Fuite sur la vanne', status: 'submitted' });
      await set('sup', far).expect(400);
      expect((await set('farsup', well)).status).toBeGreaterThanOrEqual(403);
      expect((await get('hse', `/${site}/overview`)).byZone.find((z: any) => z.zoneId === well)).toMatchObject({ total: 1, open: 1 });
      expect((await set('admin', null).expect(200)).body.zoneName).toBeNull();
      const draft = (await report('insp', { siteId: site, submit: false }).expect(201)).body;
      expect((await http().patch(`/incidents/${draft.id}/zone`).set(as('admin')).send({ zoneId: well })).status).toBeGreaterThanOrEqual(403);
    });

    it('réservées aux responsables du site, sans doublon', async () => {
      await post('sup', `/${site}/zones`, { name: 'Torche', kind: 'process' }).expect(201);
      expect((await post('sup', `/${site}/zones`, { name: ' TORCHE ', kind: 'process' }).expect(409)).body.message).toContain('Torche');
      for (const who of ['farsup', 'insp', 'viewer']) await post(who, `/${site}/zones`, { name: 'Quai', kind: 'loading' }).expect(403);
      await post('sup', `/${site}/zones`, { name: 'Quai', kind: 'nimporte' }).expect(400);
      const id = await zone('Quai', 'loading');
      const s = (await http().patch(`/sites/${site}/zones/${id}`).set(as('hse')).send({ name: 'Quai de chargement', kind: 'loading' }).expect(200)).body;
      expect(s.zones.map((z: any) => z.name)).toEqual(['Quai de chargement', 'Torche']);
      await http().patch(`/sites/${site}/zones/${id}`).set(as('hse')).send({ name: 'torche', kind: 'loading' }).expect(409);
      await http().delete(`/sites/${site}/zones/${new Types.ObjectId()}`).set(as('hse')).expect(404);
    });

    it('sont reconnues dans une note vocale', async () => {
      await zone('Puits EB-12'); await zone('Puits EB-1'); await zone('Bac de stockage', 'tank');
      const m = async (t: string) => (await app.get(SitesService).matchZone(site, t))?.name ?? null;
      expect(await m('fuite d’huile près du puits EB 12 à El Borma')).toBe('Puits EB-12');
      expect(await m('odeur de gaz au puits eb-1')).toBe('Puits EB-1');
      expect(await m('déversement au bac de stockage')).toBe('Bac de stockage');
      expect(await m('fuite au puits')).toBeNull();
      expect(await m('')).toBeNull();
    });
  });

  describe('plan', () => {
    const send = (who: string, file = PLAN, name = 'plan.png') => http().post(`/sites/${site}/plan`).set(as(who)).attach('file', file, name);

    it('s’ajoute, se nettoie, se remplace et ne se montre qu’aux gens du site', async () => {
      await http().put(`/sites/${site}/layout`).set(as('sup')).send({ zones: [], markers: [] }).expect(400); // pas encore de plan
      const s = (await send('sup', PHOTO, 'plan.jpg').expect(200)).body;
      expect(s.plan).toMatchObject({ url: expect.stringMatching(new RegExp(`^/sites/${site}/plan\\?v=`)), width: expect.any(Number) });
      expect(JSON.stringify(s)).not.toContain('objectKey');
      const img = await http().get(s.plan.url).set(as('insp')).expect(200);
      expect(img.headers['content-type']).toBe('image/jpeg');
      expect(img.headers['cache-control']).toContain('immutable');
      expect(img.body.includes('Exif')).toBe(false); // position de l'appareil retirée
      expect((await http().get('/sites').set(as('insp'))).body.find((x: any) => x.id === site).hasPlan).toBe(true);
      await http().get(s.plan.url).set(as('stranger')).expect(403);
      await http().get(s.plan.url).expect(401);
      const again = (await send('sup').expect(200)).body;
      expect(again.plan.url).not.toBe(s.plan.url);
      expect((await http().get(again.plan.url).set(as('viewer')).expect(200)).headers['content-type']).toBe('image/png');
      expect((await send('sup', Buffer.from('%PDF-1.7 rien'), 'plan.pdf').expect(400)).body.message).toContain('PDF');
      await send('farsup').expect(403);
      await send('insp').expect(403);
    });

    it('porte les zones et les repères de sécurité', async () => {
      const well = await zone('Puits EB-12'), tank = await zone('Bac', 'tank');
      await send('sup').expect(200);
      const put = (body: object) => http().put(`/sites/${site}/layout`).set(as('sup')).send(body);
      const s = (await put({ zones: [{ id: well, x: 0.25, y: 0.5 }], markers: [{ kind: 'assembly', label: 'Parking nord', x: 0.9, y: 0.1 }, { kind: 'extinguisher', x: 0.3, y: 0.4 }] }).expect(200)).body;
      expect(s.zones.find((z: any) => z.id === well)).toMatchObject({ x: 0.25, y: 0.5 });
      expect(s.zones.find((z: any) => z.id === tank)).toMatchObject({ x: null, y: null });
      expect(s.markers).toEqual([{ kind: 'assembly', label: 'Parking nord', x: 0.9, y: 0.1 }, { kind: 'extinguisher', label: '', x: 0.3, y: 0.4 }]);
      await put({ zones: [{ id: well, x: 1.2, y: 0.5 }], markers: [] }).expect(400);
      await put({ zones: [{ id: String(new Types.ObjectId()), x: 0.2, y: 0.5 }], markers: [] }).expect(400);
      await put({ zones: [], markers: [{ kind: 'bombe', x: 0.2, y: 0.5 }] }).expect(400);
      expect((await get('insp', `/${site}`)).markers).toHaveLength(2); // les envois refusés n'ont rien changé
      // Nouveau plan : les repères restent, à vérifier. Plan enlevé : tout ce qui était dessus part, pas les zones.
      expect((await send('sup').expect(200)).body.markers).toHaveLength(2);
      const gone = (await http().delete(`/sites/${site}/plan`).set(as('sup')).expect(200)).body;
      expect(gone).toMatchObject({ plan: null, markers: [] });
      expect(gone.zones.map((z: any) => [z.name, z.x])).toEqual([['Bac', null], ['Puits EB-12', null]]);
      await http().get(`/sites/${site}/plan`).set(as('sup')).expect(404);
    });
  });

  describe('page du site', () => {
    it('rassemble tout, et ne montre à l’inspecteur que ce qui le regarde', async () => {
      weather.enabled = true;
      const well = await zone('Puits EB-12');
      await zone('Atelier', 'workshop');
      const a = (await report('insp', { siteId: site, zoneId: well, severity: 'critical' }).expect(201)).body;
      await report('sup', { siteId: site, severity: 'low', title: 'Casque abîmé' }).expect(201);
      await report('stranger', { siteId: other }).expect(201);
      await http().post(`/incidents/${a.id}/transitions`).set(as('sup')).send({ to: 'approved' }).expect(200);
      await models.actions.create({ incidentId: new Types.ObjectId(a.id), title: 'Changer le joint', assigneeId: new Types.ObjectId(ids.sup), dueDate: new Date(Date.now() - 3 * DAY), status: 'open', completedAt: null } as any);
      await models.inspections.create({ siteId: new Types.ObjectId(site), title: 'Ronde EPI', assigneeId: new Types.ObjectId(ids.insp), dueDate: new Date(Date.now() + DAY), status: 'planned', completedAt: null, spontaneous: false } as any);
      await models.ppeStock.create({ siteId: new Types.ObjectId(site), item: 'helmet', size: 'M', quantity: 1, min: 5, moves: [] } as any);

      const o = await get('sup', `/${site}/overview`);
      expect(o.site).toMatchObject({ id: site, can: { manage: false, edit: true } });
      expect(o.weather.now).toMatchObject({ temp: 24 });
      expect(o.incidents).toMatchObject({ open: 2, critical: 1, toValidate: 1, month: 2 });
      expect(o.incidents.items.find((i: any) => i.id === a.id)).toMatchObject({ zoneName: 'Puits EB-12', severity: 'critical' });
      expect(o.actions).toMatchObject({ open: 1, late: 1, items: [{ title: 'Changer le joint', late: true, assignee: 'sup Test', reference: a.reference }] });
      expect(o.inspections).toMatchObject({ planned: 1, late: 0, items: [{ title: 'Ronde EPI', assignee: 'insp Test' }] });
      expect(o.ppe.low).toMatchObject([{ item: 'helmet', size: 'M', quantity: 1, min: 5 }]);
      expect(o.people).toMatchObject({ inCharge: [{ fullName: 'sup Test' }], team: [{ fullName: 'insp Test' }] });
      expect(o.byZone).toMatchObject([{ name: 'Puits EB-12', total: 1, open: 1, serious: 1 }, { name: 'Atelier', total: 0 }, { zoneId: null, total: 1 }]);
      expect(o.score.current.score).toBe(100 - SCORE_RULES.critical - SCORE_RULES.lateAction);

      const mine = await get('insp', `/${site}/overview`);
      expect(mine).toMatchObject({ actions: null, ppe: null, score: null, byZone: [], incidents: { open: 1 }, inspections: { planned: 1 }, site: { can: { manage: false, edit: false } } });
      await get('insp', `/${other}/overview`, 403);
      await get('sup', `/${other}/overview`); // l'encadrement compare les sites
      await get('sup', '/nimporte/overview', 404);
    });
  });

  describe('note de sécurité', () => {
    const none: MonthFacts = { critical: 0, high: 0, medium: 0, minor: 0, lateActions: 0, inspectionsDue: 0, inspectionsOnTime: 0, inspectionsDone: 0, permits: 0, ended: true };

    it('suit des règles simples, et signaler un petit problème ne coûte rien', () => {
      expect(scoreMonth(none)).toMatchObject({ score: null, level: null });
      expect(scoreMonth({ ...none, minor: 30, inspectionsDone: 1 })).toMatchObject({ score: 100, level: 'good' });
      expect(scoreMonth({ ...none, minor: 1 }).score).toBe(90); // mois terminé sans aucune inspection
      expect(scoreMonth({ ...none, minor: 1, ended: false }).score).toBe(100);
      expect(scoreMonth({ ...none, critical: 1, inspectionsDue: 4, inspectionsOnTime: 3, inspectionsDone: 4 })).toMatchObject({ score: 75, level: 'watch' });
      expect(scoreMonth({ ...none, critical: 9, lateActions: 20, inspectionsDue: 2 })).toMatchObject({ score: 0, level: 'poor' });
    });

    it('se calcule mois par mois, avec ce qui était en retard à la fin de chacun', async () => {
      const now = new Date('2026-08-15T09:00:00Z'), S = new Types.ObjectId(site);
      const inc = (occurredAt: string, severity: string, type = 'leak') => models.incidents.create({ siteId: S, severity, type, occurredAt: new Date(occurredAt), status: 'closed', reporterId: new Types.ObjectId() } as any);
      const june = await inc('2026-06-10T10:00:00Z', 'high');
      await inc('2026-07-02T10:00:00Z', 'critical', 'near_miss');
      await inc('2026-08-03T10:00:00Z', 'medium');
      await inc('2026-08-04T10:00:00Z', 'critical').then((d) => { d.status = 'draft'; });
      await models.actions.create({ incidentId: june._id, dueDate: new Date('2026-06-20'), completedAt: new Date('2026-07-10T08:00:00Z'), status: 'verified' } as any);
      const visit = (due: string, done: string | null, spontaneous = false) => models.inspections.create({ siteId: S, dueDate: new Date(due), completedAt: done ? new Date(done) : null, spontaneous } as any);
      await visit('2026-07-15', '2026-07-15T18:00:00Z'); // le jour même : à temps
      await visit('2026-07-20', '2026-07-22T08:00:00Z');
      await visit('2026-08-20', null); // pas encore due
      const [s] = await app.get(SiteBoardService).scores(4, site, now);
      expect(s.trend.map((t) => [t.month, t.score])).toEqual([['2026-05', null], ['2026-06', 100 - 10 - 5 - 10], ['2026-07', 100 - 10], ['2026-08', 97]]);
      expect(s.current).toMatchObject({ score: 97, level: 'good', facts: { medium: 1, ended: false } });
      const all = await get('viewer', '/scores?months=3');
      expect(all.rules.critical).toBe(20);
      expect(all.sites).toHaveLength((await http().get('/sites').set(as('viewer'))).body.length);
      await get('insp', '/scores', 403);
    });
  });
});
