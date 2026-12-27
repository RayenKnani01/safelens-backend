import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

describe('sites par utilisateur', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let sites: { id: string; name: string }[];
  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    t = await createTestApp();
    app = t.app;
    sites = (await http().get('/sites').set(await auth(Role.Admin))).body;
  });
  afterEach(() => app.close());

  async function auth(role: Role, siteIds: string[] = []) {
    const email = `${role}${t.models.users.docs.length}@test.tn`;
    await t.models.users.create({ fullName: role, email, role, siteIds: siteIds as any, passwordHash: await UsersService.hash('Secret@123') });
    const r = await http().post('/auth/login').send({ email, password: 'Secret@123' });
    return { Authorization: `Bearer ${r.body.accessToken}` };
  }
  const NEW = { fullName: 'Sami Ben Ali', email: 'sami@test.tn', password: 'Password1!', role: 'inspector' };

  it('affecte plusieurs sites et les renvoie partout', async () => {
    const h = await auth(Role.Admin);
    const ids = [sites[0].id, sites[1].id];
    const { body } = await http().post('/users').set(h).send({ ...NEW, siteIds: ids }).expect(201);
    expect(body).toMatchObject({ siteIds: ids, siteId: ids[0] });
    const login = await http().post('/auth/login').send({ email: NEW.email, password: NEW.password });
    const me = await http().get('/auth/me').set({ Authorization: `Bearer ${login.body.accessToken}` }).expect(200);
    expect(me.body.siteIds).toEqual(ids);
    const people = await http().get('/users/assignees').set(await auth(Role.Supervisor)).expect(200);
    expect(people.body.find((p: any) => p.id === body.id).siteIds).toEqual(ids);
    const cleared = await http().patch(`/users/${body.id}`).set(h).send({ siteIds: [] }).expect(200);
    expect(cleared.body).toMatchObject({ siteIds: [], siteId: null });
  });

  it('un ancien compte garde son site unique, et changer son rôle ne touche pas à ses sites', async () => {
    const h = await auth(Role.Admin);
    const u = await t.models.users.create({ fullName: 'Ancien', email: 'old@test.tn', role: Role.Inspector, siteId: sites[2].id as any, passwordHash: 'x' });
    const r = await http().patch(`/users/${u._id}`).set(h).send({ role: 'supervisor' }).expect(200);
    expect(r.body).toMatchObject({ role: 'supervisor', siteIds: [sites[2].id] });
  });

  it('le maximum est de 4 par défaut et l’administrateur peut le changer', async () => {
    const h = await auth(Role.Admin);
    const five = sites.slice(0, 5).map((s) => s.id);
    const refused = await http().post('/users').set(h).send({ ...NEW, siteIds: five }).expect(400);
    expect(refused.body.message).toContain('Maximum 4');
    expect((await http().get('/settings').set(h).expect(200)).body).toMatchObject({ maxSitesPerUser: 4 });
    expect((await http().patch('/settings').set(h).send({ maxSitesPerUser: 5 }).expect(200)).body).toMatchObject({ maxSitesPerUser: 5 });
    await http().post('/users').set(h).send({ ...NEW, siteIds: five }).expect(201);
    await http().patch('/settings').set(h).send({ maxSitesPerUser: 0 }).expect(400);
    await http().get('/settings').set(await auth(Role.HseManager)).expect(403);
  });

  it('refuse un site inconnu ou en double', async () => {
    const h = await auth(Role.Admin);
    await http().post('/users').set(h).send({ ...NEW, siteIds: ['000000000000000000000000'] }).expect(400);
    await http().post('/users').set(h).send({ ...NEW, siteIds: [sites[0].id, sites[0].id] }).expect(400);
  });

  it('un superviseur filtre les incidents de ses sites', async () => {
    const insp = await auth(Role.Inspector);
    for (const s of [sites[0], sites[1]]) await http().post('/incidents').set(insp).send({ title: `Fuite ${s.name}`, type: 'leak', siteId: s.id }).expect(201);
    const sup = await auth(Role.Supervisor, [sites[1].id]);
    const all = await http().get('/incidents').set(sup).expect(200);
    const mine = await http().get('/incidents?mySites=true').set(sup).expect(200);
    expect(all.body.total).toBe(2);
    expect(mine.body.items.map((i: any) => i.siteId)).toEqual([sites[1].id]);
  });
});
