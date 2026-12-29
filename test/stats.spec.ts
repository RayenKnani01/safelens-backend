import { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { ActionsService } from '../src/incidents/actions/actions.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@123';
const binary = (res: any, cb: (e: Error | null, b: Buffer) => void) => {
  const c: Buffer[] = [];
  res.on('data', (x: Buffer) => c.push(x));
  res.on('end', () => cb(null, Buffer.concat(c)));
};

describe('HSE indicators, Excel export and escalation', () => {
  let app: INestApplication;
  let models: any;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });

  beforeEach(async () => {
    ({ app, models } = await createTestApp());
    const users = app.get(UsersService);
    for (const [name, role] of [['inspector', Role.Inspector], ['other', Role.Inspector], ['supervisor', Role.Supervisor],
      ['hse', Role.HseManager]] as [string, Role][]) {
      const u = await users.create({ fullName: `${name} test`, email: `${name}@test.tn`, password: PASSWORD, role });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(() => app.close());

  const report = (who: string, body: object) => http().post('/incidents').set(as(who))
    .send({ title: 'Rapport', type: 'leak', severity: 'medium', submit: true, ...body }).expect(201).then((r) => r.body.id as string);
  const move = (id: string, who: string, to: string) => http().post(`/incidents/${id}/transitions`).set(as(who)).send({ to }).expect(200);

  it('computes the monthly trend, breakdowns, delays and late actions', async () => {
    const twoMonthsAgo = new Date();
    twoMonthsAgo.setUTCMonth(twoMonthsAgo.getUTCMonth() - 2, 10);
    const a = await report('inspector', { type: 'fire', severity: 'critical' });
    await report('inspector', { type: 'leak', severity: 'high', occurredAt: twoMonthsAgo.toISOString() });
    await report('other', { type: 'leak', severity: 'low' });
    await http().post('/incidents').set(as('inspector')).send({ title: 'Brouillon', type: 'ppe', severity: 'low' }).expect(201); // exclu

    await move(a, 'supervisor', 'approved');
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const act = (await http().post(`/incidents/${a}/actions`).set(as('supervisor'))
      .send({ title: 'Éteindre et sécuriser', assigneeId: ids.other, dueDate: tomorrow }).expect(201)).body;
    models.actions.docs.find((x: any) => String(x._id) === act.id).dueDate = new Date(Date.now() - 5 * 86_400_000);

    const s = (await http().get('/incidents/stats/overview?months=6').set(as('hse')).expect(200)).body;
    expect(s.trend).toHaveLength(6);
    expect(s.trend[5].total).toBe(2);
    expect(s.trend[3].total).toBe(1);
    expect(s.trend[5].critical).toBe(1);
    expect(s.kpis).toMatchObject({ total: 3, open: 3, critical: 1, toValidate: 2 });
    expect(s.kpis.avgValidationHours).toBeGreaterThanOrEqual(0);
    expect(s.kpis.actions).toMatchObject({ total: 1, open: 1, late: 1, latePct: 100 });
    expect(s.byType[0]).toEqual({ type: 'leak', count: 2 });
    expect(s.bySeverity.map((x: any) => x.count)).toEqual([1, 0, 1, 1]);

    // Un inspecteur ne voit que ses rapports ; un mois seul ne garde que le mois en cours.
    const mine = (await http().get('/incidents/stats/overview?months=1').set(as('inspector')).expect(200)).body;
    expect(mine.kpis.total).toBe(1);
    await http().get('/incidents/stats/overview?siteId=nope').set(as('hse')).expect(400);
  });

  it('exports the filtered list and its actions to Excel', async () => {
    const a = await report('inspector', { title: 'Fuite vanne V-12', severity: 'high', place: 'Station' });
    await report('other', { title: 'Casque manquant', type: 'ppe', severity: 'low' });
    await move(a, 'supervisor', 'approved');
    const due = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    await http().post(`/incidents/${a}/actions`).set(as('supervisor')).send({ title: 'Changer le joint', assigneeId: ids.inspector, dueDate: due }).expect(201);

    const r = await http().get('/incidents/export.xlsx?severity=high').set(as('supervisor')).buffer(true).parse(binary).expect(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    expect(r.headers['content-disposition']).toMatch(/derricksafe-incidents-\d{4}-\d{2}-\d{2}\.xlsx/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.body);
    const ws = wb.getWorksheet('Incidents')!;
    expect(ws.rowCount).toBe(2); // en-tête + 1 incident « élevée »
    expect(ws.getRow(2).getCell(3).value).toBe('Fuite vanne V-12');
    expect(ws.getRow(2).getCell(5).value).toBe('Élevée');
    expect(ws.getRow(2).getCell(6).value).toBe('Actions en cours');
    const wa = wb.getWorksheet('Actions correctives')!;
    expect(wa.getRow(2).getCell(2).value).toBe('Changer le joint');
    expect(wa.getRow(2).getCell(3).value).toBe('inspector test');

    // L'inspecteur n'exporte que ses propres rapports.
    const own = await http().get('/incidents/export.xlsx').set(as('other')).buffer(true).parse(binary).expect(200);
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(own.body);
    expect(wb2.getWorksheet('Incidents')!.rowCount).toBe(2);
  });

  it('escalates an action still open three days after its due date, once', async () => {
    const a = await report('inspector', {});
    await move(a, 'supervisor', 'approved');
    const due = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const act = (await http().post(`/incidents/${a}/actions`).set(as('supervisor')).send({ title: 'Baliser', assigneeId: ids.other, dueDate: due }).expect(201)).body;
    const doc = models.actions.docs.find((x: any) => String(x._id) === act.id);
    const svc = app.get(ActionsService);

    doc.dueDate = new Date(Date.now() - 2 * 86_400_000); // 1 à 2 jours de retard : rappel, pas d'escalade
    await svc.notifyOverdue();
    let hse = (await http().get('/notifications').set(as('hse'))).body.items.map((n: any) => n.kind);
    expect(hse).not.toContain('action_escalated');

    doc.dueDate = new Date(Date.now() - 5 * 86_400_000);
    expect(await svc.escalate()).toBe(1);
    expect(await svc.escalate()).toBe(0);
    hse = (await http().get('/notifications').set(as('hse'))).body.items;
    expect(hse[0]).toMatchObject({ kind: 'action_escalated', actionId: act.id });
    expect(hse[0].title).toMatch(/retard de \d+ jours/);
    expect((await http().get('/notifications').set(as('supervisor'))).body.items[0].kind).toBe('action_escalated');
  });
});
