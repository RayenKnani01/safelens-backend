/**
 * Test d'intégration avec une vraie base MongoDB (Atlas ou locale).
 * Ignoré sauf si MONGODB_URI_TEST est défini. Utilisez une base dédiée : elle est vidée.
 *   MONGODB_URI_TEST="mongodb+srv://.../safelens_test" npm test
 */
import { INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Connection } from 'mongoose';
import request from 'supertest';
import { setupApp } from '../src/setup';
import { PermitsService } from '../src/permits/permits.service';
import { SitesService } from '../src/sites/sites.service';
import { AccountStatus } from '../src/users/user.schema';
import { UsersService } from '../src/users/users.service';
import { currentStep, totpAt } from '../src/auth/totp';
import { Role } from '../src/common/role.enum';

const uri = process.env.MONGODB_URI_TEST;
const run = uri ? describe : describe.skip;

/** Garde-fou : la base est vidée, donc son nom doit contenir « test ». */
function assertTestDatabase(u: string) {
  const name = new URL(u.replace(/^mongodb(\+srv)?:/, 'http:')).pathname.slice(1);
  if (!/test/i.test(name)) throw new Error(`MONGODB_URI_TEST doit viser une base de test (nom actuel : « ${name || 'aucun'} »)`);
}

run('real MongoDB', () => {
  let app: INestApplication;

  beforeAll(async () => {
    assertTestDatabase(uri!);
    // Avant d'importer AppModule : la config est lue à l'import, et l'environnement passe avant .env.
    process.env.MONGODB_URI = uri;
    process.env.STORAGE_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'safelens-mongo-'));
    process.env.AI_SERVICE_URL = '';
    process.env.OTP_EXEMPT_DOMAINS = 'test.tn';
    process.env.SMTP_USER = '';
    process.env.SMTP_PASS = '';
    const { AppModule } = await import('../src/app.module');
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const conn = ref.get<Connection>(getConnectionToken());
    if (conn.name && !/test/i.test(conn.name)) throw new Error(`Connecté à « ${conn.name} » au lieu d'une base de test`);
    app = ref.createNestApplication();
    setupApp(app, []);
    await app.init();
    await app.get<Connection>(getConnectionToken()).dropDatabase();
    await app.get<Connection>(getConnectionToken()).syncIndexes();
    await app.get(UsersService).create({ fullName: 'Admin Test', email: 'admin@test.tn', password: 'Admin@2026', role: Role.Admin });
  });

  afterAll(async () => {
    if (!app) return;
    await app.get<Connection>(getConnectionToken()).dropDatabase();
    await app.close();
  });

  const login = async () =>
    (await request(app.getHttpServer()).post('/auth/login').send({ email: 'admin@test.tn', password: 'Admin@2026' })).body.accessToken;

  it('creates incidents, numbers them, filters and runs the workflow', async () => {
    const users = app.get(UsersService);
    await users.create({ fullName: 'Insp', email: 'insp@test.tn', password: 'Insp@2026', role: Role.Inspector });
    await users.create({ fullName: 'HSE', email: 'hse@test.tn', password: 'Hse@20266', role: Role.HseManager });
    const tok = async (email: string, password: string) =>
      (await request(app.getHttpServer()).post('/auth/login').send({ email, password })).body.accessToken;
    const insp = { Authorization: `Bearer ${await tok('insp@test.tn', 'Insp@2026')}` };
    const hse = { Authorization: `Bearer ${await tok('hse@test.tn', 'Hse@20266')}` };
    const srv = () => request(app.getHttpServer());

    const uuid = '3f1c2b9e-8a4d-4c6f-9b2a-1d2e3f4a5b6c';
    const a = await srv().post('/incidents').set(insp)
      .send({ title: 'Fuite vanne', severity: 'high', type: 'leak', location: { lat: 34.7, lng: 10.7 }, clientUuid: uuid, submit: true }).expect(201);
    await srv().post('/incidents').set(insp).send({ title: 'Fuite vanne', clientUuid: uuid }).expect(200);
    const b = await srv().post('/incidents').set(insp).send({ title: 'Casque manquant', type: 'ppe' }).expect(201);
    expect(a.body.reference).toMatch(/-0001$/);
    expect(b.body.reference).toMatch(/-0002$/);
    expect(b.body.location).toBeNull();

    const list = await srv().get('/incidents?status=submitted&q=fuite').set(hse).expect(200);
    expect(list.body.total).toBe(1);
    expect(list.body.items[0].reporter.fullName).toBe('Insp');

    await srv().post(`/incidents/${a.body.id}/transitions`).set(hse).send({ to: 'returned', comment: 'Photo ?' }).expect(200);
    const back = await srv().get(`/incidents/${a.body.id}`).set(insp).expect(200);
    expect(back.body.history.map((h: any) => h.to)).toEqual(['draft', 'submitted', 'returned']);
    expect(back.body.canEdit).toBe(true);
  });

  it('stores media on real MongoDB, including concurrent uploads', async () => {
    const users = app.get(UsersService);
    await users.create({ fullName: 'Insp2', email: 'insp2@test.tn', password: 'Insp@2026', role: Role.Inspector });
    const t = (await request(app.getHttpServer()).post('/auth/login').send({ email: 'insp2@test.tn', password: 'Insp@2026' })).body.accessToken;
    const h = { Authorization: `Bearer ${t}` };
    const srv = () => request(app.getHttpServer());
    const id = (await srv().post('/incidents').set(h).send({ title: 'Photos concurrentes' }).expect(201)).body.id;
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
    await Promise.all([0, 1, 2, 3].map((i) =>
      srv().post(`/incidents/${id}/media`).set(h).attach('file', jpeg, { filename: `p${i}.jpg`, contentType: 'image/jpeg' }).expect(201)));
    const audio = await srv().post(`/incidents/${id}/media`).set(h)
      .attach('file', Buffer.alloc(500, 3), { filename: 'n.m4a', contentType: 'audio/mp4' }).expect(201);
    expect(audio.body.transcript.status).toBe('unavailable');
    const d = await srv().get(`/incidents/${id}`).set(h).expect(200);
    expect(d.body.media.filter((m: any) => m.kind === 'photo')).toHaveLength(4);
    await srv().delete(`/incidents/${id}/media/${audio.body.id}`).set(h).expect(204);
    expect((await srv().get(`/incidents/${id}`).set(h)).body.media).toHaveLength(4);
  });

  it('logs in and lists users', async () => {
    const users = await request(app.getHttpServer()).get('/users')
      .set('Authorization', `Bearer ${await login()}`).expect(200);
    expect(users.body.map((u: any) => u.email)).toContain('admin@test.tn');
  });

  it('accounts: lockout, codes, sessions and recovery codes use atomic updates', async () => {
    const http = () => request(app.getHttpServer());
    const users = app.get(UsersService);
    await users.create({ fullName: 'Lock', email: 'lock@test.tn', password: 'Lock@2026', role: Role.Inspector });
    const tries = await Promise.all(Array.from({ length: 12 }, () => http().post('/auth/login').send({ email: 'lock@test.tn', password: 'faux' })));
    expect(tries.filter((r) => r.status === 401)).toHaveLength(5);
    expect(tries.filter((r) => r.status === 429)).toHaveLength(7);

    const h = { Authorization: `Bearer ${await login()}` };
    const list = (await http().get('/users').set(h).expect(200)).body;
    const locked = list.find((u: any) => u.email === 'lock@test.tn');
    expect(locked).toMatchObject({ status: 'active' });
    expect(locked.lockedUntil).toBeTruthy();
    await http().post(`/users/${locked.id}/unlock`).set(h).expect(200);

    const inv = (await http().post('/users/invite').set(h).send({ fullName: 'Invitée', email: 'invitee@test.tn', role: 'inspector' }).expect(201)).body;
    expect(inv).toMatchObject({ sent: false, user: { status: 'invited' } });
    const accept = () => http().post('/auth/invitation/accept').send({ email: 'invitee@test.tn', code: inv.code, password: 'Invitee2026' });
    expect((await Promise.all([accept(), accept()])).map((r) => r.status).sort()).toEqual([200, 400]);

    const s = (await http().post('/auth/login').send({ email: 'invitee@test.tn', password: 'Invitee2026' }).expect(200)).body;
    const me = { Authorization: `Bearer ${s.accessToken}` };
    const { secret } = (await http().post('/auth/me/totp/setup').set(me).send({ password: 'Invitee2026' }).expect(200)).body;
    const step = currentStep();
    const { recoveryCodes } = (await http().post('/auth/me/totp/enable').set(me).send({ code: totpAt(secret, step) }).expect(200)).body;
    const challenge = async () => (await http().post('/auth/login').send({ email: 'invitee@test.tn', password: 'Invitee2026' }).expect(200)).body;
    const c = await challenge();
    expect(c).toMatchObject({ otpRequired: true, method: 'totp' });
    await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code: totpAt(secret, step) }).expect(400);
    const ok = (await http().post('/auth/login/verify').send({ challengeId: c.challengeId, code: recoveryCodes[0] }).expect(200)).body;
    await http().post('/auth/login/verify').send({ challengeId: (await challenge()).challengeId, code: recoveryCodes[0] }).expect(400);

    expect((await http().get('/auth/me/sessions').set(me).expect(200)).body).toHaveLength(2);
    await http().delete('/auth/me/sessions').set(me).expect(204);
    await http().get('/auth/me').set({ Authorization: `Bearer ${ok.accessToken}` }).expect(401);
    await http().get('/auth/me').set(me).expect(200);
    expect((await http().post('/auth/login').send({ email: 'invitee@test.tn', password: 'Invitee2026', deviceToken: ok.deviceToken })).body.otpRequired).toBe(true);
    expect((await http().get('/settings').set(h).expect(200)).body).toMatchObject({ signupEnabled: true, allowedEmailDomains: [] });
    expect((await http().patch('/settings').set(h).send({ allowedEmailDomains: ['etap.com.tn'] }).expect(200)).body.allowedEmailDomains).toEqual(['etap.com.tn']);
  });

  it('users: every administrator action saves on real MongoDB', async () => {
    const http = () => request(app.getHttpServer());
    const h = { Authorization: `Bearer ${await login()}` };
    const users = app.get(UsersService);
    const u = await users.create({ fullName: 'Géré', email: 'gere@test.tn', password: 'Gere@2026', role: Role.Inspector });
    const id = String(u._id);
    const patch = async (body: object) => (await http().patch(`/users/${id}`).set(h).send(body).expect(200)).body;
    const site = (await http().get('/sites').set(h).expect(200)).body[0]?.id;

    // Un seul champ envoyé : les autres restent.
    expect(await patch({ isActive: false })).toMatchObject({ isActive: false, fullName: 'Géré', role: 'inspector', language: 'fr' });
    await http().post('/auth/login').send({ email: 'gere@test.tn', password: 'Gere@2026' }).expect(403);
    expect(await patch({ isActive: true })).toMatchObject({ isActive: true, fullName: 'Géré' });
    expect(await patch({ role: 'supervisor' })).toMatchObject({ role: 'supervisor', isActive: true, fullName: 'Géré' });
    if (site) expect(await patch({ siteIds: [site] })).toMatchObject({ siteIds: [site], role: 'supervisor' });
    expect(await patch({ siteIds: [] })).toMatchObject({ siteIds: [], role: 'supervisor' });

    // Un compte d'avant cette fonction, sans les nouveaux champs.
    await app.get<Connection>(getConnectionToken()).collection('users').updateOne({ _id: u._id }, {
      $unset: { status: 1, siteIds: 1, emailVerifiedAt: 1, requestNote: 1, lastLoginAt: 1, totpSecret: 1, totpEnabledAt: 1, totpLastStep: 1, recoveryHashes: 1 },
    });
    expect(await patch({ isActive: false })).toMatchObject({ isActive: false, status: 'active' });
    expect(await patch({ isActive: true, role: 'inspector' })).toMatchObject({ isActive: true, role: 'inspector' });

    await http().post(`/users/${id}/unlock`).set(h).expect(200);
    await http().post(`/users/${id}/logout`).set(h).expect(204);
    await http().post(`/users/${id}/reset-totp`).set(h).expect(400); // pas d'application activée
    await http().delete(`/users/${id}`).set(h).expect(400); // déjà servi
    const inv = (await http().post('/users/invite').set(h).send({ fullName: 'À annuler', email: 'annuler@test.tn', role: 'viewer' }).expect(201)).body;
    expect((await http().post(`/users/${inv.user.id}/invite`).set(h).expect(200)).body.code).not.toBe(inv.code);
    await http().delete(`/users/${inv.user.id}`).set(h).expect(204);

    for (const [email, decide] of [['ok@test.tn', 'approve'], ['non@test.tn', 'reject']] as const) {
      const p = await users.add({ fullName: 'Demande', email, passwordHash: 'x', role: Role.Inspector, status: AccountStatus.Pending, isActive: false });
      const r = await http().post(`/users/${p._id}/${decide}`).set(h).send(decide === 'approve' ? { role: 'inspector', siteIds: site ? [site] : [] } : { reason: 'Test' }).expect(200);
      expect(r.body.status).toBe(decide === 'approve' ? 'active' : 'rejected');
    }

    await http().patch('/settings').set(h).send({ signupEnabled: false }).expect(200);
    expect((await http().patch('/settings').set(h).send({ maxSitesPerUser: 5 }).expect(200)).body).toMatchObject({ signupEnabled: false, maxSitesPerUser: 5 });
    await http().patch('/auth/me').set(h).send({ language: 'en' }).expect(200);
    expect((await http().get('/auth/me').set(h).expect(200)).body).toMatchObject({ fullName: 'Admin Test', language: 'en' });
  });

  it('permits: full life, two people at once, expiry and duplicate sends', async () => {
    const http = () => request(app.getHttpServer());
    const users = app.get(UsersService);
    const token = async (email: string, role: Role) => {
      await users.create({ fullName: email, email, password: 'Permis@2026', role });
      return { Authorization: `Bearer ${(await http().post('/auth/login').send({ email, password: 'Permis@2026' })).body.accessToken}` };
    };
    const insp = await token('pt-insp@test.tn', Role.Inspector);
    const sup = await token('pt-sup@test.tn', Role.Supervisor);
    const hse = await token('pt-hse@test.tn', Role.HseManager);
    // La base a été vidée après le démarrage : on remet les sites.
    await app.get(SitesService).seed();
    const site = (await http().get('/sites').set(insp).expect(200)).body[0].id;
    const ms = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
    const body = {
      type: 'hot_work', title: 'Soudure de la bride B-12', siteId: site, place: 'Séparateur S-201', startAt: ms(-5), endAt: ms(120), workers: ['Ali'],
      clientUuid: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    };
    const p = (await http().post('/permits').set(insp).send(body).expect(201)).body;
    expect((await http().post('/permits').set(insp).send(body).expect(201)).body.id).toBe(p.id);
    const post = (who: typeof insp, path: string, b: object = {}) => http().post(`/permits/${p.id}${path}`).set(who).send(b);
    await post(sup, '/approve').expect(200);
    // Signer et refuser en même temps : une seule décision passe.
    const both = (await Promise.all([post(hse, '/approve'), post(hse, '/reject', { reason: 'Test' })])).map((r) => r.status).sort();
    expect(both[0]).toBe(200);
    expect([400, 403, 409]).toContain(both[1]);
    const after = (await http().get(`/permits/${p.id}`).set(insp).expect(200)).body;
    expect(['approved', 'rejected']).toContain(after.status);

    const q = (await http().post('/permits').set(insp).send({ ...body, clientUuid: undefined }).expect(201)).body;
    const on = (who: typeof insp, path: string, b: object = {}) => http().post(`/permits/${q.id}${path}`).set(who).send(b);
    const all = (l: any[]) => ({ checks: l.map((c) => ({ key: c.key, value: 'ok' })) });
    await on(sup, '/approve').expect(200);
    await on(hse, '/approve').expect(200);
    await on(insp, '/start', all(q.checks)).expect(400);
    await on(insp, '/gas-tests', { o2: 20.9, lel: 0, h2s: 0, co: 0 }).expect(200);
    expect((await on(insp, '/start', all(q.checks)).expect(200)).body).toMatchObject({ status: 'active', gasReady: true });
    expect((await on(insp, '/gas-tests', { o2: 20.9, lel: 15, h2s: 0, co: 0 }).expect(200)).body.status).toBe('suspended');
    expect((await app.get(PermitsService).sweep(new Date(Date.now() + 3 * 3_600_000))).expired).toBeGreaterThanOrEqual(1);
    expect((await http().get('/permits?state=open').set(insp).expect(200)).body.map((x: any) => [x.id, x.overdue])).toEqual([[q.id, true]]);
    await on(insp, '/hand-back', all(q.closing)).expect(200);
    expect((await on(sup, '/close', { accepted: true }).expect(200)).body).toMatchObject({ status: 'closed', checks: expect.arrayContaining([expect.objectContaining({ value: 'ok' })]) });
    await http().get(`/permits/${q.id}/pdf`).set(insp).expect(200);
  });

  it('ppe: stock never goes below zero, one answer per request, history matches', async () => {
    const http = () => request(app.getHttpServer());
    const users = app.get(UsersService);
    const token = async (email: string, role: Role) => {
      const u = await users.create({ fullName: email, email, password: 'Permis@2026', role });
      return { id: String(u._id), h: { Authorization: `Bearer ${(await http().post('/auth/login').send({ email, password: 'Permis@2026' })).body.accessToken}` } };
    };
    const insp = await token('epi-insp@test.tn', Role.Inspector), sup = await token('epi-sup@test.tn', Role.Supervisor);
    await app.get(SitesService).seed();
    const siteId = (await http().get('/sites').set(insp.h).expect(200)).body[0].id;
    const post = (who: typeof insp, path: string, b: object) => http().post(`/ppe${path}`).set(who.h).send(b);

    // Premières livraisons simultanées : un seul article, toutes les quantités comptées.
    const lots = await Promise.all([1, 2, 3, 4].map((quantity) => post(sup, '/stock/receive', { siteId, item: 'gloves', size: '9', quantity })));
    expect(lots.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const { stock } = (await http().get('/ppe/overview').set(sup.h).expect(200)).body;
    expect(stock.map((s: any) => s.quantity)).toEqual([10]);

    // Douze remises d'un coup pour dix paires.
    const give = await Promise.all(Array.from({ length: 12 }, () => post(sup, '/issues', { siteId, item: 'gloves', size: '9', holderName: 'Ali Trabelsi' })));
    expect(give.map((r) => r.status).sort()).toEqual([...Array(10).fill(201), 400, 400]);
    const d = (await http().get(`/ppe/stock/${stock[0].id}`).set(sup.h).expect(200)).body;
    expect(d.quantity).toBe(0);
    expect(d.history).toHaveLength(14);
    expect(d.history.at(-1).after).toBe(d.history.at(-1).delta);

    await post(sup, '/stock/receive', { siteId, item: 'gloves', size: '9', quantity: 5 }).expect(200);
    const r = (await post(insp, '/requests', { siteId, item: 'gloves', size: '9', reason: 'new' }).expect(201)).body;
    const both = await Promise.all([post(sup, '/issues', { requestId: r.id }), post(sup, `/requests/${r.id}/refuse`, { reason: 'Test' })]);
    expect(both.map((x) => x.status).filter((x) => x < 300)).toHaveLength(1);

    const u = (await post(sup, '/units', { siteId, item: 'harness', serial: 'HN-1', lastCheckAt: new Date().toISOString() }).expect(201)).body;
    const two = await Promise.all(['Ali', 'Karim'].map((holderName) => post(sup, '/issues', { siteId, item: 'harness', unitId: u.id, holderName: `${holderName} T.` })));
    expect(two.map((x) => x.status).sort()).toEqual([201, 409]);
    expect((await post(sup, `/units/${u.id}/checks`, { ok: false, comment: 'Couture' }).expect(200)).body.state).toBe('out');
  });

  it('sites: fields, zones, plan, page and score survive a round trip', async () => {
    const http = () => request(app.getHttpServer());
    const users = app.get(UsersService), sites = app.get(SitesService);
    await sites.seed();
    expect(await sites.seed()).toBe(0);
    const admin = { Authorization: `Bearer ${await login()}` };
    const s = (await http().post('/sites').set(admin).send({ name: 'Champ de Laarich', code: 'LAR', kind: 'field', operator: 'SITEP', lat: 31.42, lng: 9.31 }).expect(201)).body;
    expect((await http().patch(`/sites/${s.id}`).set(admin).send({ operator: '', name: 'Laarich' }).expect(200)).body).toMatchObject({ name: 'Laarich', operator: null, code: 'LAR' });
    await http().post('/sites').set(admin).send({ name: 'LAARICH', kind: 'field', lat: 31, lng: 9 }).expect(409);

    const u = await users.create({ fullName: 'Insp Site', email: 'site-insp@test.tn', password: 'Permis@2026', role: Role.Inspector, siteIds: [s.id] });
    const insp = { Authorization: `Bearer ${(await http().post('/auth/login').send({ email: 'site-insp@test.tn', password: 'Permis@2026' })).body.accessToken}` };
    const well = (await http().post(`/sites/${s.id}/zones`).set(admin).send({ name: 'Puits L-1', kind: 'well' }).expect(201)).body.zones[0].id;
    const tank = (await http().post(`/sites/${s.id}/zones`).set(admin).send({ name: 'Bac', kind: 'tank' }).expect(201)).body.zones.find((z: any) => z.name === 'Bac').id;
    const renamed = (await http().patch(`/sites/${s.id}/zones/${well}`).set(admin).send({ name: 'Puits L-2', kind: 'well' }).expect(200)).body;
    expect(renamed.zones.map((z: any) => [z.id, z.name])).toEqual([[tank, 'Bac'], [well, 'Puits L-2']]); // mêmes identifiants
    const inc = (await http().post('/incidents').set(insp).send({ title: 'Fuite', severity: 'high', siteId: s.id, zoneId: well, submit: true }).expect(201)).body;
    expect(inc.zoneName).toBe('Puits L-2');

    const png = require('fs').readFileSync(require('path').join(__dirname, 'files/portrait-texte.png'));
    const plan = (await http().post(`/sites/${s.id}/plan`).set(admin).attach('file', png, 'plan.png').expect(200)).body.plan;
    await http().get(plan.url).set(insp).expect(200);
    const laid = (await http().put(`/sites/${s.id}/layout`).set(admin).send({ zones: [{ id: well, x: 0.25, y: 0.75 }], markers: [{ kind: 'assembly', x: 0.5, y: 0.5 }] }).expect(200)).body;
    expect(laid.zones.find((z: any) => z.id === well)).toMatchObject({ x: 0.25, y: 0.75 });
    expect(laid.markers).toEqual([{ kind: 'assembly', label: '', x: 0.5, y: 0.5 }]);

    const o = (await http().get(`/sites/${s.id}/overview`).set(admin).expect(200)).body;
    expect(o).toMatchObject({ incidents: { open: 1 }, byZone: [{ zoneId: well, total: 1, serious: 1 }, { zoneId: tank, total: 0 }], people: { team: [{ id: String(u._id) }] }, score: { current: { score: 90 } } });
    expect((await http().get('/sites/scores').set(admin).expect(200)).body.sites.find((x: any) => x.siteId === s.id).current.score).toBe(90);

    await http().delete(`/sites/${s.id}/zones/${well}`).set(admin).expect(200);
    expect((await http().get(`/incidents/${inc.id}`).set(insp).expect(200)).body.zoneName).toBe('Puits L-2');
    expect((await http().post(`/sites/${s.id}/close`).set(admin).send({ reason: 'Fin du champ' }).expect(200)).body).toMatchObject({ active: false, closedReason: 'Fin du champ' });
    expect((await http().get('/sites').set(insp)).body.some((x: any) => x.id === s.id)).toBe(false);
    expect((await http().post(`/sites/${s.id}/reopen`).set(admin).expect(200)).body.active).toBe(true);
    expect((await http().delete(`/sites/${s.id}/plan`).set(admin).expect(200)).body).toMatchObject({ plan: null, markers: [] });
  });
});
