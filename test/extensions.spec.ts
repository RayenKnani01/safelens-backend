import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { InspectionsService } from '../src/inspections/inspections.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@123';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]);
const M4A = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A '), Buffer.alloc(300, 1)]);
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Sprint 8: inspections, handovers, assistant, audit log', () => {
  let app: INestApplication;
  let models: any;
  let ai: any;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });

  beforeEach(async () => {
    ({ app, models, ai } = await createTestApp());
    const users = app.get(UsersService);
    for (const [name, role] of [['inspector', Role.Inspector], ['supervisor', Role.Supervisor], ['hse', Role.HseManager],
      ['viewer', Role.Viewer], ['admin', Role.Admin]] as [string, Role][]) {
      const u = await users.create({ fullName: `${name} test`, email: `${name}@test.tn`, password: PASSWORD, role });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(() => app.close());

  describe('checklists and planned inspections', () => {
    it('plans an inspection, and each non-conformity opens an incident sent to the supervisor', async () => {
      expect(await app.get(InspectionsService).seedDefaults()).toBe(3);
      const lists = (await http().get('/checklists').set(as('inspector')).expect(200)).body;
      const epi = lists.find((c: any) => c.name === 'Port des EPI');
      expect(epi.items.length).toBe(5);

      await http().post('/inspections').set(as('inspector')).send({ templateId: epi.id, assigneeId: ids.inspector, dueDate: tomorrow() }).expect(403);
      await http().post('/inspections').set(as('supervisor')).send({ templateId: epi.id, assigneeId: ids.viewer, dueDate: tomorrow() }).expect(400);
      const insp = (await http().post('/inspections').set(as('supervisor'))
        .send({ templateId: epi.id, assigneeId: ids.inspector, dueDate: tomorrow() }).expect(201)).body;
      expect(insp).toMatchObject({ status: 'planned', canComplete: false, title: 'Port des EPI' });
      const notif = (await http().get('/notifications').set(as('inspector'))).body.items[0];
      expect(notif).toMatchObject({ kind: 'inspection_assigned', targetId: insp.id });

      const mine = (await http().get('/inspections').set(as('inspector')).expect(200)).body;
      expect(mine[0].canComplete).toBe(true);
      const answers = epi.items.map((i: any) => ({ key: i.key, value: 'ok' }));
      answers[0] = { key: epi.items[0].key, value: 'nok' };
      await http().post(`/inspections/${insp.id}/complete`).set(as('inspector')).send({ answers }).expect(400); // commentaire manquant
      await http().post(`/inspections/${insp.id}/complete`).set(as('inspector')).send({ answers: answers.slice(1) }).expect(400); // point oublié
      answers[0].comment = 'Deux sous-traitants sans casque au parc à tubes';
      await http().post(`/inspections/${insp.id}/complete`).set(as('inspector')).send({ answers }).expect(400); // photo manquante
      await http().post(`/inspections/${insp.id}/photos`).set(as('inspector')).field('itemKey', answers[0].key)
        .attach('file', Buffer.from('pas une image'), 'x.jpg').expect(400);
      await http().post(`/inspections/${insp.id}/photos`).set(as('supervisor')).field('itemKey', answers[0].key).attach('file', JPEG, 'x.jpg').expect(403);
      const photo = (await http().post(`/inspections/${insp.id}/photos`).set(as('inspector')).field('itemKey', answers[0].key)
        .attach('file', JPEG, 'ecart.jpg').expect(201)).body;
      expect(photo.url).toContain(`/inspections/${insp.id}/photos/`);
      const done = (await http().post(`/inspections/${insp.id}/complete`).set(as('inspector')).send({ answers, note: 'RAS ailleurs' }).expect(200)).body;
      expect(done).toMatchObject({ status: 'done', score: 80, nonConformities: 1 });
      expect(done.incidentIds).toHaveLength(1);

      const incident = (await http().get(`/incidents/${done.incidentIds[0]}`).set(as('supervisor')).expect(200)).body;
      expect(incident).toMatchObject({ status: 'submitted', type: 'ppe', severity: 'medium' });
      expect(incident.media).toHaveLength(1); // la photo de l'écart suit dans l'incident
      expect(incident.media[0].kind).toBe('photo');
      await http().get(incident.media[0].url).set(as('supervisor')).expect(200);
      await http().get(photo.url).set(as('supervisor')).expect(200);
      expect(incident.title).toContain('casque');
      expect((await http().get('/notifications').set(as('supervisor'))).body.items.map((n: any) => n.kind)).toEqual(
        expect.arrayContaining(['inspection_done', 'incident_submitted']),
      );
      await http().post(`/inspections/${insp.id}/complete`).set(as('inspector')).send({ answers }).expect(400); // déjà rendue
    });

    it('lets managers write their own checklists', async () => {
      const c = (await http().post('/checklists').set(as('hse')).send({
        name: 'Espace confiné', items: [{ text: 'Permis d’entrée signé', severity: 'high' }, { text: 'Atmosphère mesurée' }],
      }).expect(201)).body;
      expect(c.items.map((i: any) => i.key)).toEqual(['permis-d-entree-signe', 'atmosphere-mesuree']);
      await http().post('/checklists').set(as('inspector')).send({ name: 'X', items: [{ text: 'abc' }] }).expect(403);
      const off = (await http().patch(`/checklists/${c.id}`).set(as('hse')).send({ name: 'Espace confiné', items: c.items, active: false }).expect(200)).body;
      expect(off.active).toBe(false);
      expect((await http().get('/checklists').set(as('inspector'))).body.find((x: any) => x.id === c.id)).toBeUndefined();
    });
  });

  describe('voice shift handover', () => {
    it('transcribes and summarises the note, then the next shift acknowledges it', async () => {
      const h = (await http().post('/handovers').set(as('inspector')).field('language', 'fr').attach('file', M4A, 'passation.m4a').expect(201)).body;
      expect(h.status).toBe('processing');
      await wait(60);
      const list = (await http().get('/handovers').set(as('supervisor')).expect(200)).body;
      expect(list[0]).toMatchObject({ status: 'ready', inProgress: ['Vanne V-12'], risks: ['Sol glissant'], acknowledged: false });
      expect(list[0].summary).toContain('Fuite');
      const ack = (await http().post(`/handovers/${h.id}/ack`).set(as('supervisor')).expect(200)).body;
      expect(ack.acknowledged).toBe(true);
      expect((await http().get('/notifications').set(as('hse'))).body.items[0].kind).toBe('handover_posted');
      await http().post('/handovers').set(as('viewer')).attach('file', M4A, 'x.m4a').expect(403);
      await http().post('/handovers').set(as('inspector')).field('language', 'de').attach('file', M4A, 'x.m4a').expect(400);
    });
  });

  describe('assistant', () => {
    const report = (title: string, description: string, type = 'leak') =>
      http().post('/incidents').set(as('inspector')).send({ title, description, type, severity: 'high', submit: true }).expect(201);

    it('answers from the closest incidents and only cites real ones', async () => {
      await report('Fuite d’huile pompe P-102', 'Fuite sous la pompe à Ashtart');
      await report('Agent sans casque', 'Sous-traitant sans casque à El Borma', 'ppe');
      await report('Départ de feu groupe électrogène', 'Feu maîtrisé', 'fire');

      const r = (await http().post('/assistant/ask').set(as('hse')).send({ question: 'Quelles fuites d’huile à Ashtart ?' }).expect(200)).body;
      expect(r.searched).toBe(3);
      expect(r.sources).toHaveLength(2); // la référence inventée par le modèle est écartée
      expect(r.sources[0].title).toBe('Fuite d’huile pompe P-102'); // la plus proche d'abord
      expect(ai.askCalls[0].stats).toContain('Incidents : 3');
      expect(models.incidents.docs.every((d: any) => d.embeddingStale === false && d.embedding.length === 8)).toBe(true);
      await http().post('/assistant/ask').set(as('inspector')).send({ question: 'test ?' }).expect(403);
      ai.llmReady = false;
      await http().post('/assistant/ask').set(as('hse')).send({ question: 'Et les feux ?' }).expect(503);
    });

    it('writes the monthly HSE summary and keeps it', async () => {
      await report('Fuite vanne', 'Fuite');
      const month = new Date().toISOString().slice(0, 7);
      const s = (await http().post('/assistant/monthly').set(as('hse')).send({ month }).expect(200)).body;
      expect(s).toMatchObject({ month, overview: '1 incidents.', highlights: ['Un fait marquant'] });
      expect((await http().get('/assistant/monthly').set(as('viewer')).expect(200)).body).toHaveLength(1);
      await http().post('/assistant/monthly').set(as('hse')).send({ month: '2020-01' }).expect(400); // aucun incident
      await http().post('/assistant/monthly').set(as('hse')).send({ month: '2026-13' }).expect(400);
      await http().post('/assistant/monthly').set(as('viewer')).send({ month }).expect(403);
    });
  });

  describe('audit log', () => {
    it('records who changed what, never passwords, for admins and HSE managers', async () => {
      await http().post('/auth/login').send({ email: 'inspector@test.tn', password: 'mauvais' }).expect(401);
      const id = (await http().post('/incidents').set(as('inspector')).send({ title: 'Fuite', type: 'leak', submit: true }).expect(201)).body.id;
      await http().post(`/incidents/${id}/transitions`).set(as('supervisor')).send({ to: 'approved' }).expect(200);
      await wait(20);

      const log = (await http().get('/audit').set(as('admin')).expect(200)).body;
      const actions = log.items.map((e: any) => e.action);
      expect(actions).toEqual(expect.arrayContaining(['auth.login', 'auth.login_failed', 'incident.create', 'incident.transition']));
      const t = log.items.find((e: any) => e.action === 'incident.transition');
      expect(t).toMatchObject({ entity: 'incident', entityId: id, details: { to: 'approved' }, status: 200, user: { fullName: 'supervisor test' } });
      expect(JSON.stringify(log.items)).not.toContain('mauvais');
      expect(JSON.stringify(log.items)).not.toContain(PASSWORD);
      const failed = log.items.find((e: any) => e.action === 'auth.login_failed');
      expect(failed).toMatchObject({ status: 401, details: { email: 'inspector@test.tn' } });

      const one = (await http().get(`/audit?entityId=${id}`).set(as('hse')).expect(200)).body;
      expect(one.items.every((e: any) => e.entityId === id)).toBe(true);
      await http().get('/audit').set(as('supervisor')).expect(403);
    });
  });
});
