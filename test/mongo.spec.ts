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
import { UsersService } from '../src/users/users.service';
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
});
