import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { User } from '../src/users/user.schema';
import { UsersService } from '../src/users/users.service';
import { FakeModel } from './fake-model';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@123';
const NEW_USER = { fullName: 'Sami Ben Ali', email: 'sami@test.tn', password: 'Password1!', role: 'inspector' };

describe('DerrickSafe API', () => {
  let app: INestApplication;
  let model: FakeModel<User>;
  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    const t = await createTestApp();
    app = t.app;
    model = t.models.users;
  });

  afterEach(() => app.close());

  async function makeUser(role: Role = Role.Inspector, email = `${role}@test.tn`, isActive = true) {
    return model.create({ fullName: `Test ${role}`, email, role, isActive, language: 'fr', siteId: null,
      passwordHash: await UsersService.hash(PASSWORD) });
  }

  async function authHeader(role: Role) {
    const u = await makeUser(role);
    const r = await http().post('/auth/login').send({ email: u.email, password: PASSWORD });
    return { Authorization: `Bearer ${r.body.accessToken}` };
  }

  it('GET /health is public', async () => {
    const r = await http().get('/health').expect(200);
    expect(r.body.status).toBe('ok');
  });

  describe('auth', () => {
    it('logs in (email is case-insensitive)', async () => {
      await makeUser(Role.Inspector, 'ali@test.tn');
      const r = await http().post('/auth/login').send({ email: 'ALI@test.tn', password: PASSWORD }).expect(200);
      expect(r.body.tokenType).toBe('bearer');
      expect(r.body.accessToken).toBeTruthy();
    });

    it('rejects a wrong password', async () => {
      await makeUser(Role.Inspector, 'ali@test.tn');
      await http().post('/auth/login').send({ email: 'ali@test.tn', password: 'nope' }).expect(401);
    });

    it('rejects an unknown email', () =>
      http().post('/auth/login').send({ email: 'ghost@test.tn', password: PASSWORD }).expect(401));

    it('rejects a deactivated account', async () => {
      await makeUser(Role.Inspector, 'off@test.tn', false);
      await http().post('/auth/login').send({ email: 'off@test.tn', password: PASSWORD }).expect(403);
    });

    it('validates the login body', () => http().post('/auth/login').send({ email: 'x' }).expect(400));

    it('/auth/me needs a token', () => http().get('/auth/me').expect(401));

    it('/auth/me rejects a bad token', () =>
      http().get('/auth/me').set('Authorization', 'Bearer not-a-jwt').expect(401));

    it('/auth/me returns the profile without the password hash', async () => {
      const r = await http().get('/auth/me').set(await authHeader(Role.Supervisor)).expect(200);
      expect(r.body.role).toBe('supervisor');
      expect(r.body.id).toMatch(/^[a-f0-9]{24}$/);
      expect(r.body.passwordHash).toBeUndefined();
    });

    it('changes the password', async () => {
      const h = await authHeader(Role.Inspector);
      await http().post('/auth/me/password').set(h)
        .send({ currentPassword: PASSWORD, newPassword: 'NewPass@2026' }).expect(204);
      await http().post('/auth/login').send({ email: 'inspector@test.tn', password: 'NewPass@2026' }).expect(200);
    });

    it('refuses a token once the account is deactivated', async () => {
      const h = await authHeader(Role.Supervisor);
      model.docs[0].isActive = false;
      await http().get('/auth/me').set(h).expect(401);
    });
  });

  describe('users', () => {
    it.each([Role.Inspector, Role.Viewer])('refuses %s', async (role) => {
      await http().get('/users').set(await authHeader(role)).expect(403);
    });

    it.each([Role.Inspector, Role.Supervisor, Role.HseManager, Role.Viewer])('does not let %s create an account with a password', async (role) => {
      await http().post('/users').set(await authHeader(role)).send({ fullName: 'X Y', email: 'x@test.tn', password: 'Secret@123' }).expect(403);
    });

    it('creates active users who can log in', async () => {
      const h = await authHeader(Role.Admin);
      const r = await http().post('/users').set(h).send(NEW_USER).expect(201);
      expect(r.body.isActive).toBe(true);
      await http().post('/auth/login').send({ email: 'sami@test.tn', password: 'Password1!' }).expect(200);
    });

    it('creates and lists users', async () => {
      const h = await authHeader(Role.Admin);
      const r = await http().post('/users').set(h).send(NEW_USER).expect(201);
      expect(r.body.email).toBe('sami@test.tn');
      const list = await http().get('/users').set(h).expect(200);
      expect(list.body.map((u: any) => u.email)).toContain('sami@test.tn');
    });

    it('rejects a duplicate email', async () => {
      const h = await authHeader(Role.Admin);
      await http().post('/users').set(h).send(NEW_USER).expect(201);
      await http().post('/users').set(h).send(NEW_USER).expect(409);
    });

    it('changes role and deactivates', async () => {
      const h = await authHeader(Role.Admin);
      const { body } = await http().post('/users').set(h).send(NEW_USER);
      await http().post('/auth/login').send({ email: 'sami@test.tn', password: 'Password1!' }).expect(200);
      const r = await http().patch(`/users/${body.id}`).set(h).send({ role: 'supervisor', isActive: false }).expect(200);
      expect(r.body).toMatchObject({ role: 'supervisor', isActive: false });
      await http().post('/auth/login').send({ email: 'sami@test.tn', password: 'Password1!' }).expect(403);
    });

    it('returns 404 for an unknown or invalid id', async () => {
      const h = await authHeader(Role.Admin);
      await http().patch('/users/000000000000000000000000').set(h).send({ isActive: false }).expect(404);
      await http().patch('/users/not-an-id').set(h).send({ isActive: false }).expect(404);
    });

    it('filters by role and rejects an unknown role', async () => {
      const h = await authHeader(Role.Admin);
      await http().post('/users').set(h).send(NEW_USER);
      const r = await http().get('/users?role=inspector').set(h).expect(200);
      expect(r.body.length).toBeGreaterThan(0);
      expect(r.body.every((u: any) => u.role === 'inspector')).toBe(true);
      await http().get('/users?role=boss').set(h).expect(400);
    });

    it('rejects a short password and unknown fields', async () => {
      const h = await authHeader(Role.Admin);
      await http().post('/users').set(h).send({ ...NEW_USER, password: 'short' }).expect(400);
      await http().post('/users').set(h).send({ ...NEW_USER, isAdmin: true }).expect(400);
    });
  });
});
