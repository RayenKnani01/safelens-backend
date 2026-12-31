import { INestApplication } from '@nestjs/common';
import { AddressInfo } from 'net';
import request from 'supertest';
import { WebSocket } from 'ws';
import { Role } from '../src/common/role.enum';
import { DENIED } from '../src/live/live.gateway';
import { LiveHub } from '../src/live/live.hub';
import { topicsOf } from '../src/live/live.interceptor';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@2026';

/** Un appareil connecté : garde ce que le serveur lui a dit. */
class Device {
  readonly said: string[] = [];
  closed: number | null = null;
  ready = false;
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (m) => {
      const j = JSON.parse(String(m));
      if (j.ready) this.ready = true;
      this.said.push(...(j.changed ?? []));
    });
    ws.on('close', (code) => (this.closed = code));
    ws.on('error', () => undefined);
  }
  static async open(port: number, first: string | null) {
    const d = new Device(new WebSocket(`ws://127.0.0.1:${port}/live`));
    await new Promise((r) => d.ws.once('open', r));
    if (first !== null) d.ws.send(first);
    await until(() => d.ready || d.closed !== null);
    return d;
  }
}
const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 10));
};
const quiet = () => new Promise((r) => setTimeout(r, 250));

describe('Live updates', () => {
  let app: INestApplication;
  let port: number;
  let site: any;
  const tokens: Record<string, string> = {};
  const devices: Device[] = [];
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const device = async (who: string) => {
    const d = await Device.open(port, JSON.stringify({ token: tokens[who] }));
    devices.push(d);
    return d;
  };

  beforeEach(async () => {
    let models;
    ({ app, models } = await createTestApp());
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
    site = models.sites.docs[0];
    for (const [name, role] of [['sami', Role.Inspector], ['amira', Role.Inspector], ['karim', Role.Supervisor]] as [string, Role][]) {
      await app.get(UsersService).create({ fullName: name, email: `${name}@test.tn`, password: PASSWORD, role, siteIds: [String(site._id)] });
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(async () => {
    for (const d of devices.splice(0)) d.ws.terminate();
    await app.close();
  });

  it('refuses a device without a valid token, and any other address', async () => {
    for (const first of [JSON.stringify({ token: 'faux' }), JSON.stringify({}), 'pas du json']) expect((await Device.open(port, first)).closed).toBe(DENIED);
    const elsewhere = new WebSocket(`ws://127.0.0.1:${port}/autre`);
    await expect(new Promise((_, no) => elsewhere.once('error', no))).rejects.toThrow();
    expect(app.get(LiveHub).size).toBe(0);
  });

  it('tells every device what to read again after a change, never the content', async () => {
    const [sami, karim] = [await device('sami'), await device('karim')];
    await http().post('/incidents').set(as('sami')).send({ title: 'Fuite secrète', submit: false }).expect(201);
    await until(() => karim.said.includes('incidents'));
    expect(karim.said).toEqual(expect.arrayContaining(['incidents', 'actions', 'sites']));
    expect(sami.said).toContain('incidents');
    sami.said.length = karim.said.length = 0;
    await http().get('/incidents').set(as('sami')).expect(200); // une lecture ne change rien
    await http().post('/incidents').set(as('sami')).send({ type: 'nimporte' }).expect(400); // un refus non plus
    await quiet();
    expect([sami.said, karim.said]).toEqual([[], []]);
  });

  it('sends a notification only to the people it is for', async () => {
    const [sami, amira, karim] = [await device('sami'), await device('amira'), await device('karim')];
    await http().post('/emergencies').set(as('karim')).send({ type: 'evacuation', kind: 'fire', siteId: String(site._id) }).expect(201);
    await until(() => sami.said.includes('notifications') && amira.said.includes('notifications'));
    for (const d of [sami, amira, karim]) expect(d.said).toContain('emergencies');
    await quiet();
    expect(karim.said).not.toContain('notifications'); // celui qui lance ne se prévient pas lui-même
  });

  it('counts devices, and forgets those that leave', async () => {
    const d = await device('sami');
    await device('sami');
    expect(app.get(LiveHub).size).toBe(2);
    d.ws.close();
    await until(() => app.get(LiveHub).size === 1);
    expect(app.get(LiveHub).size).toBe(1);
  });

  it('knows what each address changes', () => {
    expect(topicsOf('GET', '/incidents')).toBeNull();
    expect(topicsOf('POST', '/auth/login')).toBeNull();
    expect(topicsOf('POST', '/auth/register')).toEqual({ topics: ['users'], mine: false });
    expect(topicsOf('PATCH', '/auth/me')).toEqual({ topics: ['me'], mine: true });
    expect(topicsOf('PATCH', '/notifications/:id/read')).toEqual({ topics: ['notifications'], mine: true });
    expect(topicsOf('POST', '/permits/:id/sign')?.topics).toContain('permits');
  });
});
