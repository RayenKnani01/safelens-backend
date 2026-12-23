import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { InspectionsService } from '../src/inspections/inspections.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@123';
const DAY = 86_400_000;
const day = (offset: number) => {
  const d = new Date(Date.now() + offset * DAY);
  d.setUTCHours(0, 0, 0, 0);
  return d;
};
const iso = (d: Date) => d.toISOString().slice(0, 10);
const weekday = (d: Date) => d.getUTCDay() || 7;

describe('Inspections: recurrence, reminders, spontaneous inspections', () => {
  let app: INestApplication;
  let models: any;
  let service: InspectionsService;
  let epi: any;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const kinds = async (who: string) => (await http().get('/notifications').set(as(who))).body.items.map((n: any) => n.kind);

  beforeEach(async () => {
    ({ app, models } = await createTestApp());
    service = app.get(InspectionsService);
    const users = app.get(UsersService);
    for (const [name, role] of [['inspector', Role.Inspector], ['supervisor', Role.Supervisor], ['hse', Role.HseManager]] as [string, Role][]) {
      const u = await users.create({ fullName: `${name} test`, email: `${name}@test.tn`, password: PASSWORD, role });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
    await service.seedDefaults();
    epi = (await http().get('/checklists').set(as('inspector'))).body.find((c: any) => c.name === 'Port des EPI');
  });
  afterEach(() => app.close());

  it('a weekly schedule creates the next 7 days of inspections at once, then one more each week', async () => {
    const target = weekday(day(3));
    const s = (await http().post('/inspection-schedules').set(as('supervisor'))
      .send({ templateId: epi.id, assigneeId: ids.inspector, frequency: 'weekly', weekday: target }).expect(201)).body;
    expect(s).toMatchObject({ title: 'Port des EPI', frequency: 'weekly', weekday: target, active: true });
    expect(iso(new Date(s.lastDueDate))).toBe(iso(day(3)));
    expect(iso(new Date(s.nextDueDate))).toBe(iso(day(10)));

    const mine = (await http().get('/inspections').set(as('inspector'))).body;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ scheduleId: s.id, spontaneous: false });
    expect(iso(new Date(mine[0].dueDate))).toBe(iso(day(3)));
    expect(await kinds('inspector')).toContain('inspection_assigned');

    expect(await service.generateAll(new Date())).toBe(0); // rien de neuf dans la fenêtre
    expect(await service.generateAll(new Date(Date.now() + 7 * DAY))).toBe(1); // une semaine plus tard
    expect(models.inspections.docs).toHaveLength(2);

    await http().patch(`/inspection-schedules/${s.id}`).set(as('supervisor')).send({ active: false }).expect(200);
    expect(await service.generateAll(new Date(Date.now() + 14 * DAY))).toBe(0);
    await http().post('/inspection-schedules').set(as('inspector')).send({ templateId: epi.id, assigneeId: ids.inspector, frequency: 'weekly' }).expect(403);
    await http().post('/inspection-schedules').set(as('supervisor')).send({ templateId: epi.id, assigneeId: ids.inspector, frequency: 'daily' }).expect(400);
  });

  it('a monthly schedule falls on its day of the month', async () => {
    const target = day(5);
    await http().post('/inspection-schedules').set(as('hse'))
      .send({ templateId: epi.id, assigneeId: ids.inspector, frequency: 'monthly', dayOfMonth: Math.min(target.getUTCDate(), 28) }).expect(201);
    const list = (await http().get('/inspection-schedules').set(as('supervisor'))).body;
    expect(list).toHaveLength(1);
    expect(new Date(list[0].nextDueDate).getUTCDate()).toBe(Math.min(target.getUTCDate(), 28));
  });

  it('reminds the inspector the day before, and escalates after 2 days late', async () => {
    const plan = (offset: number) => models.inspections.create({
      templateId: epi.id, title: 'Port des EPI', items: epi.items, siteId: null, assigneeId: ids.inspector, createdBy: ids.supervisor,
      dueDate: day(offset), status: 'planned',
    });
    await plan(1);
    await plan(-3);
    await plan(-1); // en retard d'un jour seulement : pas encore d'escalade
    expect(await service.sweep()).toEqual({ reminded: 1, escalated: 1 });
    expect(await service.sweep()).toEqual({ reminded: 0, escalated: 0 }); // une seule fois
    expect(await kinds('inspector')).toEqual(expect.arrayContaining(['inspection_reminder', 'inspection_overdue']));
    expect(await kinds('supervisor')).toContain('inspection_overdue');
    expect(await kinds('hse')).toContain('inspection_overdue');
  });

  it('an inspector can start an unplanned inspection in the field; supervisors hear about it', async () => {
    const i = (await http().post('/inspections/start').set(as('inspector')).send({ templateId: epi.id }).expect(201)).body;
    expect(i).toMatchObject({ spontaneous: true, canComplete: true, assignee: { fullName: 'inspector test' } });
    const answers = epi.items.map((x: any) => ({ key: x.key, value: 'ok' }));
    await http().post(`/inspections/${i.id}/complete`).set(as('inspector')).send({ answers }).expect(200);
    expect(await kinds('supervisor')).toContain('inspection_done');
    await http().post('/inspections/start').set(as('inspector')).send({ templateId: '6b0000000000000000000000' }).expect(400);
  });
});
