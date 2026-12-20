import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { Role } from '../src/common/role.enum';
import { DEMO_PASSWORD, DEMO_USERS, seedDemoIncidents } from '../src/database/demo-data';
import { IncidentsService } from '../src/incidents/incidents.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@123';
const BASE = {
  title: 'Fuite sur la vanne V-12',
  description: 'Fuite d’huile au pied de la vanne',
  type: 'leak',
  severity: 'high',
  location: { lat: 34.74, lng: 10.76 },
  place: 'Station de pompage',
};

describe('Incidents API', () => {
  let app: INestApplication;
  let tokens: Record<string, string>;
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });

  beforeEach(async () => {
    ({ app } = await createTestApp());
    const users = app.get(UsersService);
    tokens = {};
    const accounts: [string, Role][] = [
      ['inspector', Role.Inspector], ['inspector2', Role.Inspector], ['supervisor', Role.Supervisor],
      ['hse', Role.HseManager], ['admin', Role.Admin], ['viewer', Role.Viewer],
    ];
    for (const [name, role] of accounts) {
      await users.create({ fullName: `${name} test`, email: `${name}@test.tn`, password: PASSWORD, role });
      const r = await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD });
      tokens[name] = r.body.accessToken;
    }
  });

  afterEach(() => app.close());

  const create = (who = 'inspector', body: object = {}) => http().post('/incidents').set(as(who)).send({ ...BASE, ...body });
  const move = (who: string, id: string, to: string, comment?: string) =>
    http().post(`/incidents/${id}/transitions`).set(as(who)).send({ to, comment });

  describe('create', () => {
    it('creates a draft with a reference, location and history', async () => {
      const r = await create().expect(201);
      expect(r.body).toMatchObject({
        reference: expect.stringMatching(/^INC-\d{4}-0001$/),
        status: 'draft', severity: 'high', type: 'leak',
        location: { lat: 34.74, lng: 10.76 },
        reporter: { fullName: 'inspector test' },
        canEdit: true,
      });
      expect(r.body.history).toHaveLength(1);
      expect(r.body.allowedTransitions).toEqual([{ to: 'submitted', commentRequired: false }]);
    });

    it('submits directly and numbers references in sequence', async () => {
      await create();
      const r = await create('inspector', { submit: true }).expect(201);
      expect(r.body.reference).toMatch(/-0002$/);
      expect(r.body.status).toBe('submitted');
      expect(r.body.history.map((h: any) => h.to)).toEqual(['draft', 'submitted']);
    });

    it('is idempotent on clientUuid (offline resend returns 200, no duplicate)', async () => {
      const clientUuid = randomUUID();
      const first = await create('inspector', { clientUuid }).expect(201);
      const again = await create('inspector', { clientUuid }).expect(200);
      expect(again.body.id).toBe(first.body.id);
      const list = await http().get('/incidents').set(as('inspector')).expect(200);
      expect(list.body.total).toBe(1);
    });

    it('rejects viewers and admins', async () => {
      await create('viewer').expect(403);
      await create('admin').expect(403);
    });

    it('accepts an untitled draft but refuses to send it without a title', async () => {
      const { body } = await create('inspector', { title: undefined }).expect(201);
      expect(body.title).toBe('');
      expect(body.status).toBe('draft');
      await move('inspector', body.id, 'submitted').expect(400);
      await http().patch(`/incidents/${body.id}`).set(as('inspector')).send({ title: 'Fumée noire' }).expect(200);
      await move('inspector', body.id, 'submitted').expect(200);
    });

    it('validates input', async () => {
      await create('inspector', { title: 'ab', submit: true }).expect(400);
      await create('inspector', { title: 'x'.repeat(151) }).expect(400);
      await create('inspector', { severity: 'apocalyptic' }).expect(400);
      await create('inspector', { location: { lat: 200, lng: 10 } }).expect(400);
      await create('inspector', { clientUuid: 'not-a-uuid' }).expect(400);
      await create('inspector', { occurredAt: new Date(Date.now() + 86400000).toISOString() }).expect(400);
    });
  });

  describe('visibility', () => {
    it('inspectors only see their own incidents; managers see all', async () => {
      await create('inspector');
      await create('inspector2');
      expect((await http().get('/incidents').set(as('inspector'))).body.total).toBe(1);
      expect((await http().get('/incidents').set(as('supervisor'))).body.total).toBe(2);
      expect((await http().get('/incidents').set(as('viewer'))).body.total).toBe(2);
    });

    it("returns 404 for another inspector's incident", async () => {
      const { body } = await create('inspector2');
      await http().get(`/incidents/${body.id}`).set(as('inspector')).expect(404);
      await http().get(`/incidents/${body.id}`).set(as('supervisor')).expect(200);
      await http().get('/incidents/not-an-id').set(as('supervisor')).expect(404);
    });
  });

  describe('filters and paging', () => {
    beforeEach(async () => {
      await create('inspector', { title: 'Casque manquant', type: 'ppe', severity: 'low', submit: true });
      await create('inspector', { title: 'Feu de chiffon', type: 'fire', severity: 'critical' });
      await create('inspector2', { title: 'Fumée séparateur', type: 'smoke', severity: 'critical', submit: true });
    });

    it('filters by status (comma list), severity and type', async () => {
      const s = await http().get('/incidents?status=submitted').set(as('hse')).expect(200);
      expect(s.body.total).toBe(2);
      const multi = await http().get('/incidents?status=draft,submitted').set(as('hse'));
      expect(multi.body.total).toBe(3);
      const crit = await http().get('/incidents?severity=critical').set(as('hse'));
      expect(crit.body.items.map((i: any) => i.title).sort()).toEqual(['Feu de chiffon', 'Fumée séparateur']);
      const ppe = await http().get('/incidents?type=ppe').set(as('hse'));
      expect(ppe.body.total).toBe(1);
      await http().get('/incidents?status=bogus').set(as('hse')).expect(400);
    });

    it('searches title and reference, case-insensitive', async () => {
      expect((await http().get('/incidents?q=CASQUE').set(as('hse'))).body.total).toBe(1);
      expect((await http().get('/incidents?q=INC-').set(as('hse'))).body.total).toBe(3);
      expect((await http().get('/incidents?q=(').set(as('hse'))).body.total).toBe(0); // regex escaped
    });

    it('mine=true limits a manager to their own reports', async () => {
      await create('supervisor', { title: 'Mon incident' });
      const r = await http().get('/incidents?mine=true').set(as('supervisor'));
      expect(r.body.items.map((i: any) => i.title)).toEqual(['Mon incident']);
      expect((await http().get('/incidents?mine=false').set(as('supervisor'))).body.total).toBe(4);
    });

    it('pages results, newest first', async () => {
      const p1 = await http().get('/incidents?limit=2&page=1').set(as('hse'));
      const p2 = await http().get('/incidents?limit=2&page=2').set(as('hse'));
      expect(p1.body).toMatchObject({ total: 3, page: 1, limit: 2 });
      expect(p1.body.items).toHaveLength(2);
      expect(p2.body.items).toHaveLength(1);
      expect(p1.body.items[0].title).toBe('Fumée séparateur');
      await http().get('/incidents?limit=500').set(as('hse')).expect(400);
    });
  });

  describe('workflow', () => {
    it('runs the full lifecycle with history and per-role actions', async () => {
      const { body } = await create('inspector', { submit: true });
      const id = body.id;

      const seen = await http().get(`/incidents/${id}`).set(as('supervisor'));
      expect(seen.body.allowedTransitions.map((t: any) => t.to).sort()).toEqual(['approved', 'returned']);

      await move('supervisor', id, 'approved').expect(200);
      await move('supervisor', id, 'actions_in_progress').expect(200);
      await move('supervisor', id, 'verification').expect(200);
      await move('supervisor', id, 'closed').expect(403); // only the HSE manager closes
      const closed = await move('hse', id, 'closed').expect(200);

      expect(closed.body.status).toBe('closed');
      expect(closed.body.allowedTransitions).toEqual([]);
      expect(closed.body.history.map((h: any) => h.to)).toEqual(
        ['draft', 'submitted', 'approved', 'actions_in_progress', 'verification', 'closed']);
      expect(closed.body.history[5].by.fullName).toBe('hse test');
    });

    it('return needs a comment; the reporter fixes and resubmits', async () => {
      const { body } = await create('inspector', { submit: true });
      await move('supervisor', body.id, 'returned').expect(400);
      await move('supervisor', body.id, 'returned', 'Ajouter une photo').expect(200);

      await http().patch(`/incidents/${body.id}`).set(as('inspector2')).send({ title: 'Piraté' }).expect(404);
      const edited = await http().patch(`/incidents/${body.id}`).set(as('inspector')).send({ description: 'Photo ajoutée' }).expect(200);
      expect(edited.body.description).toBe('Photo ajoutée');

      const r = await move('inspector', body.id, 'submitted').expect(200);
      expect(r.body.history.find((h: any) => h.to === 'returned').comment).toBe('Ajouter une photo');
    });

    it('blocks invalid jumps and wrong roles', async () => {
      const { body } = await create('inspector');
      await move('inspector', body.id, 'closed').expect(400);
      await move('supervisor', body.id, 'submitted').expect(403); // only the reporter submits
      await move('viewer', body.id, 'submitted').expect(403);
      await move('inspector', body.id, 'submitted').expect(200);
      await move('inspector', body.id, 'approved').expect(403);
      await http().patch(`/incidents/${body.id}`).set(as('inspector')).send({ title: 'Trop tard' }).expect(403);
    });
  });

  it('seeds demo incidents across every status, once', async () => {
    const users = app.get(UsersService);
    for (const [fullName, email, role] of DEMO_USERS) await users.create({ fullName, email, password: DEMO_PASSWORD, role });
    const incidents = app.get(IncidentsService);
    expect(await seedDemoIncidents(users, incidents)).toBe(8);
    expect(await seedDemoIncidents(users, incidents)).toBe(0);
    const all = await http().get('/incidents?limit=100').set(as('hse'));
    expect(new Set(all.body.items.map((i: any) => i.status))).toEqual(
      new Set(['submitted', 'returned', 'actions_in_progress', 'verification', 'closed']));
  });
});
