import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { ActionsService } from '../src/incidents/actions/actions.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@123';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

describe('Corrective actions, notifications and PDF', () => {
  let app: INestApplication;
  let models: any;
  let tokens: Record<string, string>;
  let ids: Record<string, string>;
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const notes = async (who: string) => (await http().get('/notifications').set(as(who)).expect(200)).body;

  beforeEach(async () => {
    ({ app, models } = await createTestApp());
    const users = app.get(UsersService);
    tokens = {};
    ids = {};
    for (const [name, role] of [['inspector', Role.Inspector], ['tech', Role.Inspector], ['supervisor', Role.Supervisor],
      ['hse', Role.HseManager], ['viewer', Role.Viewer]] as [string, Role][]) {
      const u = await users.create({ fullName: `${name} test`, email: `${name}@test.tn`, password: PASSWORD, role });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(() => app.close());

  /** Incident envoyé puis validé par le superviseur. */
  async function approvedIncident(severity = 'high') {
    const r = await http().post('/incidents').set(as('inspector'))
      .send({ title: 'Fuite sur la vanne V-12', description: 'Fuite d’huile', type: 'leak', severity, place: 'Station', submit: true })
      .expect(201);
    await http().post(`/incidents/${r.body.id}/transitions`).set(as('supervisor')).send({ to: 'approved' }).expect(200);
    return r.body.id as string;
  }
  const assign = (incidentId: string, body: object = {}) => http().post(`/incidents/${incidentId}/actions`).set(as('supervisor'))
    .send({ title: 'Remplacer le joint de la vanne', assigneeId: ids.tech, dueDate: tomorrow(), fromAi: true, ...body });

  it('notifies supervisors of a new report, louder when critical, and the reporter when it is approved', async () => {
    await approvedIncident('critical');
    const sup = await notes('supervisor');
    expect(sup.unread).toBe(1);
    expect(sup.items[0]).toMatchObject({ kind: 'incident_critical', read: false });
    expect((await notes('hse')).items[0].title).toContain('CRITIQUE');
    expect((await notes('inspector')).items[0]).toMatchObject({ kind: 'incident_approved' });
    expect((await notes('viewer')).items).toHaveLength(0);

    await http().post(`/notifications/${sup.items[0].id}/read`).set(as('inspector')).expect(404); // pas la sienne
    await http().post(`/notifications/${sup.items[0].id}/read`).set(as('supervisor')).expect(204);
    expect((await notes('supervisor')).unread).toBe(0);
    await http().post('/notifications/read-all').set(as('hse')).expect(200);
    expect((await notes('hse')).unread).toBe(0);
  });

  it('runs the full action cycle: assign, do with a photo proof, reject, redo, verify, then close the incident', async () => {
    const incidentId = await approvedIncident();
    await assign(incidentId).set(as('inspector')).expect(403); // un inspecteur n'assigne pas
    await assign(incidentId, { dueDate: '2020-01-01' }).expect(400);
    await assign(incidentId, { assigneeId: ids.viewer }).expect(400);
    const a = (await assign(incidentId).expect(201)).body;
    expect(a).toMatchObject({ status: 'open', overdue: false, fromAi: true, assignee: { fullName: 'tech test' }, incident: { reference: expect.any(String) } });

    let incident = (await http().get(`/incidents/${incidentId}`).set(as('hse'))).body;
    expect(incident.status).toBe('actions_in_progress');
    await http().post(`/incidents/${incidentId}/transitions`).set(as('supervisor')).send({ to: 'verification' }).expect(400);

    // Le technicien voit son action et la notification, sans accès à l'incident lui-même.
    expect((await notes('tech')).items[0]).toMatchObject({ kind: 'action_assigned', actionId: a.id });
    const mine = (await http().get('/actions').set(as('tech')).expect(200)).body;
    expect(mine).toHaveLength(1);
    expect(mine[0].canComplete).toBe(true);
    await http().get(`/incidents/${incidentId}`).set(as('tech')).expect(404);

    const done = (u: string, file: Buffer | null = JPEG) => {
      const req = http().post(`/actions/${a.id}/complete`).set(as(u)).field('note', 'Joint remplacé, zone nettoyée');
      return file ? req.attach('file', file, 'preuve.jpg') : req;
    };
    await done('inspector').expect(404);
    await done('tech', null).expect(400);
    const d = (await done('tech').expect(200)).body;
    expect(d).toMatchObject({ status: 'done', completionNote: 'Joint remplacé, zone nettoyée', proofUrl: `/actions/${a.id}/proof` });
    const proof = await http().get(`/actions/${a.id}/proof`).set(as('supervisor')).expect(200);
    expect(proof.headers['content-type']).toBe('image/jpeg');
    expect((await notes('supervisor')).items[0].kind).toBe('action_done');

    await http().post(`/actions/${a.id}/verify`).set(as('supervisor')).send({ accepted: false }).expect(400);
    const back = (await http().post(`/actions/${a.id}/verify`).set(as('supervisor')).send({ accepted: false, comment: 'Photo floue' }).expect(200)).body;
    expect(back.status).toBe('open');
    expect((await notes('tech')).items[0]).toMatchObject({ kind: 'action_rejected', body: 'Photo floue' });

    await done('tech').expect(200);
    const ok = (await http().post(`/actions/${a.id}/verify`).set(as('supervisor')).send({ accepted: true }).expect(200)).body;
    expect(ok.status).toBe('verified');
    expect(ok.history.map((h: any) => h.event)).toEqual(['created', 'done', 'rejected', 'done', 'verified']);

    // Toutes les actions vérifiées : l'incident passe seul en vérification, le responsable HSE est prévenu.
    incident = (await http().get(`/incidents/${incidentId}`).set(as('hse'))).body;
    expect(incident.status).toBe('verification');
    expect((await notes('hse')).items[0].kind).toBe('incident_to_verify');
    await http().post(`/incidents/${incidentId}/transitions`).set(as('hse')).send({ to: 'closed' }).expect(200);
    expect((await notes('inspector')).items[0].kind).toBe('incident_closed');
  });

  it('lists late actions and reminds the people concerned once', async () => {
    const incidentId = await approvedIncident();
    const a = (await assign(incidentId).expect(201)).body;
    const doc = models.actions.docs.find((x: any) => String(x._id) === a.id);
    doc.dueDate = new Date(Date.now() - 3 * 86_400_000);

    const late = (await http().get('/actions?scope=all&status=overdue').set(as('supervisor')).expect(200)).body;
    expect(late.map((x: any) => x.id)).toEqual([a.id]);
    expect(late[0].overdue).toBe(true);
    // scope=all est réservé aux rôles qui voient tout
    expect((await http().get('/actions?scope=all').set(as('inspector')).expect(200)).body).toHaveLength(0);

    const svc = app.get(ActionsService);
    expect(await svc.notifyOverdue()).toBe(1);
    expect(await svc.notifyOverdue()).toBe(0);
    expect((await notes('tech')).items[0].kind).toBe('action_overdue');
    expect((await notes('supervisor')).items[0].kind).toBe('action_overdue');
  });

  it('exports the incident sheet as a PDF', async () => {
    const incidentId = await approvedIncident();
    await http().post(`/incidents/${incidentId}/media`).set(as('supervisor')).attach('file', JPEG, 'x.jpg').expect(403);
    await assign(incidentId).expect(201);
    const r = await http().get(`/incidents/${incidentId}/pdf`).set(as('supervisor')).buffer(true)
      .parse((res, cb) => { const c: Buffer[] = []; res.on('data', (x: Buffer) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); })
      .expect(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.headers['content-disposition']).toMatch(/INC-\d{4}-\d{4}\.pdf/);
    expect((r.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    if (process.env.PDF_OUT) require('fs').writeFileSync(process.env.PDF_OUT, r.body);
    await http().get(`/incidents/${incidentId}/pdf`).set(as('tech')).expect(404);
  });

  it('lists people to assign for managers only', async () => {
    const list = (await http().get('/users/assignees').set(as('supervisor')).expect(200)).body;
    expect(list.map((u: any) => u.fullName).sort()).toEqual(['hse test', 'inspector test', 'supervisor test', 'tech test']);
    await http().get('/users/assignees').set(as('inspector')).expect(403);
  });
});
