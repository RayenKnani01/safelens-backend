import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASS = 'Secret@123';

describe('Qui gère quel compte', () => {
  let app: INestApplication;
  let models: Awaited<ReturnType<typeof createTestApp>>['models'];
  let A: string, B: string;
  const ids: Record<string, string> = {}, tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const patch = (who: string, target: string, body: object) => http().patch(`/users/${ids[target]}`).set(as(who)).send(body);
  const names = async (who: string) => (await http().get('/users').set(as(who)).expect(200)).body.map((u: any) => u.fullName).sort();

  beforeEach(async () => {
    ({ app, models } = await createTestApp());
    [A, B] = models.sites.docs.slice(0, 2).map((s: any) => String(s._id));
    for (const [name, role, siteIds, extra] of [
      ['admin', Role.Admin, []], ['hse', Role.HseManager, []], ['hse2', Role.HseManager, []], ['karim', Role.Supervisor, [A]], ['partout', Role.Supervisor, []],
      ['sami', Role.Inspector, [A]], ['amira', Role.Inspector, [A, B]], ['loin', Role.Inspector, [B]], ['direction', Role.Viewer, []],
      ['demande', Role.Inspector, [], { status: 'pending', isActive: false }], ['ambitieux', Role.Supervisor, [], { status: 'pending', isActive: false }],
    ] as [string, Role, string[], object?][]) {
      const u: any = await app.get(UsersService).create({ fullName: name, email: `${name}@test.tn`, password: PASS, role, siteIds });
      Object.assign(u, extra);
      ids[name] = String(u._id);
      if (!extra) tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASS }).expect(200)).body.accessToken;
    }
  });
  afterEach(() => app.close());

  it('chacun ne voit que les comptes qu’il gère', async () => {
    expect(await names('admin')).toHaveLength(11);
    expect(await names('hse')).toEqual(['ambitieux', 'amira', 'demande', 'direction', 'karim', 'loin', 'partout', 'sami']);
    expect(await names('karim')).toEqual(['amira', 'demande', 'sami']);
    expect(await names('partout')).toEqual(['amira', 'demande', 'loin', 'sami']);
    await http().get('/users').set(as('direction')).expect(403);
    expect((await http().get('/users/rights').set(as('karim')).expect(200)).body).toMatchObject({ roles: ['inspector'], sites: [A], maxSitesPerUser: 4 });
    expect((await http().get('/users/rights').set(as('hse')).expect(200)).body).toMatchObject({ roles: ['inspector', 'supervisor', 'viewer'], sites: null });
    const can = Object.fromEntries((await http().get('/users').set(as('karim'))).body.map((u: any) => [u.fullName, u.can]));
    expect(can.sami).toEqual({ edit: true, email: false, disable: true, remove: false, totp: false });
    expect(can.amira.disable).toBe(false); // elle travaille aussi sur le site B
  });

  it('personne ne se donne plus de droits, ni n’en donne au-dessus des siens', async () => {
    for (const role of ['supervisor', 'hse_manager', 'admin', 'viewer']) await patch('karim', 'sami', { role }).expect(403);
    for (const role of ['hse_manager', 'admin']) await patch('hse', 'sami', { role }).expect(403);
    for (const [who, target] of [['karim', 'karim'], ['hse', 'hse'], ['hse', 'hse2'], ['hse', 'admin'], ['karim', 'hse'], ['karim', 'partout'], ['karim', 'loin']]) {
      await patch(who, target, { fullName: 'Pirate' }).expect(403);
    }
    await http().post('/users/invite').set(as('karim')).send({ fullName: 'Chef', email: 'chef@test.tn', role: 'supervisor', siteIds: [A] }).expect(403);
    await http().post('/users/invite').set(as('hse')).send({ fullName: 'Chef', email: 'chef@test.tn', role: 'admin' }).expect(403);
    await http().post(`/users/${ids.ambitieux}/approve`).set(as('karim')).send({ role: 'inspector', siteIds: [A] }).expect(403);
    await http().post(`/users/${ids.demande}/approve`).set(as('hse')).send({ role: 'admin' }).expect(403);
    await patch('hse', 'sami', { email: 'autre@test.tn' }).expect(403); // sinon « mot de passe oublié » lui donnerait le compte
    await http().post(`/users/${ids.sami}/reset-totp`).set(as('hse')).expect(403);
    expect(models.users.docs.map((u: any) => u.role).filter((r: string) => r === 'admin')).toHaveLength(1);
  });

  it('un responsable HSE gère inspecteurs, superviseurs et direction', async () => {
    const r = await patch('hse', 'sami', { fullName: 'Sami Ben Ali', role: 'supervisor', siteIds: [B] }).expect(200);
    expect(r.body).toMatchObject({ fullName: 'Sami Ben Ali', role: 'supervisor', siteIds: [B], can: { edit: true, remove: true } });
    await patch('hse', 'karim', { isActive: false }).expect(200);
    await http().get('/auth/me').set(as('karim')).expect(401);
    await http().get(`/users/${ids.loin}/departure`).set(as('hse')).expect(200);
    await http().delete(`/users/${ids.loin}`).set(as('hse')).expect(204);
    await http().post(`/users/${ids.ambitieux}/approve`).set(as('hse')).send({ role: 'supervisor', siteIds: [A] }).expect(200);
    await http().post(`/users/${ids.demande}/reject`).set(as('hse')).send({ reason: 'Inconnu' }).expect(200);
  });

  it('un superviseur gère les inspecteurs de ses sites, sans toucher aux autres sites', async () => {
    await patch('karim', 'sami', { fullName: 'Sami', language: 'ar' }).expect(200);
    await patch('karim', 'sami', { siteIds: [A, B] }).expect(403); // B n'est pas à lui
    await patch('karim', 'amira', { siteIds: [A] }).expect(403); // il lui retirerait B
    await patch('karim', 'amira', { isActive: false }).expect(403);
    expect((await patch('karim', 'amira', { siteIds: [B] }).expect(200)).body).toMatchObject({ siteIds: [B], can: { edit: false } });
    await patch('karim', 'amira', { siteIds: [A, B] }).expect(403); // elle n'est plus dans son équipe

    await patch('karim', 'sami', { isActive: false }).expect(200);
    await http().get('/auth/me').set(as('sami')).expect(401);
    await patch('karim', 'sami', { isActive: true }).expect(200);
    await http().post(`/users/${ids.sami}/unlock`).set(as('karim')).expect(200);
    await http().post(`/users/${ids.sami}/logout`).set(as('karim')).expect(204);
    await http().delete(`/users/${ids.sami}`).set(as('karim')).expect(403);
  });

  it('un superviseur valide une demande et invite, sur ses sites seulement', async () => {
    const approve = (siteIds: string[]) => http().post(`/users/${ids.demande}/approve`).set(as('karim')).send({ role: 'inspector', siteIds });
    await approve([]).expect(403);
    await approve([A, B]).expect(403);
    expect((await approve([A]).expect(200)).body).toMatchObject({ status: 'active', siteIds: [A], can: { edit: true, disable: true } });
    const invite = (siteIds: string[]) => http().post('/users/invite').set(as('karim')).send({ fullName: 'Nouveau', email: 'nouveau@test.tn', role: 'inspector', siteIds });
    await invite([B]).expect(403);
    const { user } = (await invite([A]).expect(201)).body;
    expect(user.can.remove).toBe(true);
    await http().post(`/users/${user.id}/invite`).set(as('karim')).expect(200);
    await http().delete(`/users/${user.id}`).set(as('karim')).expect(204); // invitation annulée
  });

  it('l’administrateur garde tous ses droits, mais pas celui de se supprimer', async () => {
    await patch('admin', 'hse', { role: 'admin' }).expect(200);
    await http().delete(`/users/${ids.admin}`).set(as('admin')).expect(400);
    await patch('admin', 'karim', { email: 'karim2@test.tn' }).expect(200);
  });
});
