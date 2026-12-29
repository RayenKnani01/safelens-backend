import { INestApplication } from '@nestjs/common';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { NotificationKind } from '../src/notifications/notification.schema';
import { NotificationsService } from '../src/notifications/notifications.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@2026';

describe('Phone alerts (ntfy)', () => {
  let app: INestApplication;
  let ntfy: Server;
  let received: any[];
  let status: number;
  let ids: Record<string, string>;
  let tokens: Record<string, string>;
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const until = async (n: number) => {
    for (let i = 0; i < 100 && received.length < n; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30)); // rien de plus n'arrive
    expect(received).toHaveLength(n);
  };
  const notify = (who: string, kind = NotificationKind.IncidentSubmitted) =>
    app.get(NotificationsService).notify([ids[who]], { kind, title: 'Fuite à El Borma INC-2026-0001', body: 'Sami Ben Ali, pompe 3' });

  beforeEach(async () => {
    received = [];
    status = 200;
    ntfy = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c)).on('end', () => {
        received.push(JSON.parse(body));
        res.writeHead(status).end('{}');
      });
    });
    await new Promise<void>((r) => ntfy.listen(0, '127.0.0.1', r));
    process.env.NTFY_URL = `http://127.0.0.1:${(ntfy.address() as AddressInfo).port}`;
    ({ app } = await createTestApp());
    ids = {};
    tokens = {};
    for (const [name, role] of [['inspector', Role.Inspector], ['supervisor', Role.Supervisor]] as [string, Role][]) {
      const u = await app.get(UsersService).create({ fullName: `${name} test`, email: `${name}@test.tn`, password: PASSWORD, role });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(async () => {
    delete process.env.NTFY_URL;
    await app.close();
    await new Promise((r) => ntfy.close(r));
  });

  it('is off until the user turns it on, and each user has a private random topic', async () => {
    expect((await http().get('/notifications/phone').set(as('inspector')).expect(200)).body).toMatchObject({ available: true, enabled: false, topic: null });
    await notify('inspector');
    await until(0);

    const a = (await http().post('/notifications/phone').set(as('inspector')).send({ enabled: true }).expect(200)).body;
    const b = (await http().post('/notifications/phone').set(as('supervisor')).send({ enabled: true }).expect(200)).body;
    expect(a.topic).toMatch(/^safelens-[0-9a-f]{32}$/);
    expect(b.topic).not.toBe(a.topic);
    await http().post('/notifications/phone').set(as('inspector')).send({ enabled: 'oui' }).expect(400);
    await http().get('/notifications/phone').expect(401);
  });

  it('sends a general text only: no name, place or reference leaves the server', async () => {
    const { topic } = (await http().post('/notifications/phone').set(as('supervisor')).send({ enabled: true })).body;
    await notify('supervisor');
    await until(1);
    expect(received[0]).toEqual({ topic, title: 'Un signalement vous concerne', message: 'Ouvrez DerrickSafe pour voir le détail.', priority: 4, click: 'safelens://alerts' });
    expect(JSON.stringify(received)).not.toMatch(/Borma|INC-|Sami/);
    await notify('supervisor', NotificationKind.IncidentCritical);
    await until(2);
    expect(received[1]).toMatchObject({ title: 'Incident critique signalé', priority: 5 });
  });

  it('stays silent while the app is open, and starts again when it goes to the background', async () => {
    await http().post('/notifications/phone').set(as('supervisor')).send({ enabled: true });
    await http().get('/notifications?app=1').set(as('supervisor')).expect(200);
    await notify('supervisor');
    await until(0);
    await http().get('/notifications').set(as('supervisor')).expect(200); // le site web ne compte pas comme l'application
    await http().post('/notifications/away').set(as('supervisor')).expect(204);
    await notify('supervisor');
    await until(1);
  });

  it('uses the language of the user, tests on demand, and stops when turned off', async () => {
    await http().post('/notifications/phone').set(as('inspector')).send({ enabled: true });
    await app.get(UsersService)['users'].findById(ids.inspector).exec().then(async (u: any) => { u.language = 'en'; await u.save(); });
    expect((await http().post('/notifications/phone/test').set(as('inspector')).expect(200)).body).toEqual({ sent: true });
    expect(received[0].title).toBe('DerrickSafe: alerts work');

    expect((await http().post('/notifications/phone').set(as('inspector')).send({ enabled: false }).expect(200)).body).toMatchObject({ enabled: false, topic: null });
    await notify('inspector');
    await until(1);
    expect((await http().post('/notifications/phone/test').set(as('inspector'))).body).toEqual({ sent: false });
    const again = (await http().post('/notifications/phone').set(as('inspector')).send({ enabled: true })).body;
    expect(again.topic).not.toBe(received[0].topic); // un canal neuf
  });

  it('never breaks the action when ntfy fails', async () => {
    await http().post('/notifications/phone').set(as('supervisor')).send({ enabled: true });
    status = 500;
    await expect(notify('supervisor')).resolves.toBeUndefined();
    await until(1);
    expect((await http().get('/notifications').set(as('supervisor'))).body.unread).toBe(1);
  });
});
