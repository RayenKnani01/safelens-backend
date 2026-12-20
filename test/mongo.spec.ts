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
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup';
import { UsersService } from '../src/users/users.service';
import { Role } from '../src/common/role.enum';

const uri = process.env.MONGODB_URI_TEST;
const run = uri ? describe : describe.skip;

run('real MongoDB', () => {
  let app: INestApplication;

  beforeAll(async () => {
    process.env.MONGODB_URI = uri;
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = ref.createNestApplication();
    setupApp(app, []);
    await app.init();
    await app.get<Connection>(getConnectionToken()).dropDatabase();
    await app.get(UsersService).create({ fullName: 'Admin Test', email: 'admin@test.tn', password: 'Admin@2026', role: Role.Admin });
  });

  afterAll(async () => {
    await app.get<Connection>(getConnectionToken()).dropDatabase();
    await app.close();
  });

  it('logs in and lists users', async () => {
    const login = await request(app.getHttpServer()).post('/auth/login')
      .send({ email: 'admin@test.tn', password: 'Admin@2026' }).expect(200);
    const users = await request(app.getHttpServer()).get('/users')
      .set('Authorization', `Bearer ${login.body.accessToken}`).expect(200);
    expect(users.body[0].email).toBe('admin@test.tn');
  });
});
