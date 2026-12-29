import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { NotificationKind } from '../src/notifications/notification.schema';
import { NotificationsService } from '../src/notifications/notifications.service';
import { isPushEndpoint, PushSender } from '../src/notifications/push-sender.service';
import { UsersService } from '../src/users/users.service';
import { FakePhone, FakePushService } from './fake-phone';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@2026';

describe('Phone alerts (Web Push)', () => {
  let app: INestApplication;
  let models: Awaited<ReturnType<typeof createTestApp>>['models'];
  let service: FakePushService;
  let iphone: FakePhone, second: FakePhone, android: FakePhone;
  let ids: Record<string, string>;
  let tokens: Record<string, string>;
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const link = (who: string, phone: FakePhone, name = 'iPhone') => http().post('/notifications/phone/devices').set(as(who)).send({ ...phone.subscription, name });
  const state = async (who: string) => (await http().get('/notifications/phone').set(as(who)).expect(200)).body;
  const notify = (who: string, kind = NotificationKind.IncidentSubmitted) =>
    app.get(NotificationsService).notify([ids[who]], { kind, title: 'Fuite à El Borma INC-2026-0001', body: 'Sami Ben Ali, pompe 3' });

  beforeEach(async () => {
    ({ app, models } = await createTestApp());
    [iphone, second, android] = [new FakePhone(), new FakePhone(), new FakePhone('fcm.googleapis.com')];
    service = new FakePushService(app.get(PushSender), [iphone, second, android]);
    ids = {};
    tokens = {};
    for (const [name, role] of [['inspector', Role.Inspector], ['supervisor', Role.Supervisor]] as [string, Role][]) {
      const u = await app.get(UsersService).create({ fullName: `${name} test`, email: `${name}@test.tn`, password: PASSWORD, role });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(() => app.close());

  it('gives the page and a lasting key, and rings nobody before a phone is linked', async () => {
    const s = await state('inspector');
    expect(s).toMatchObject({ available: true, enabled: false, devices: [], page: 'https://rayenknani01.github.io/safelens/' });
    expect(Buffer.from(s.key, 'base64url')).toHaveLength(65);
    expect((await state('supervisor')).key).toBe(s.key);
    expect(models.pushKeys.docs).toHaveLength(1);
    expect(JSON.stringify(s)).not.toContain(models.pushKeys.docs[0].privateKey);
    await notify('inspector');
    await service.until(0);
    expect((await http().post('/notifications/phone/test').set(as('inspector')).expect(200)).body).toEqual({ sent: false });
    await http().get('/notifications/phone').expect(401);
  });

  it('sends a general text only, that the phone alone can read: no name, place or reference', async () => {
    const r = (await link('supervisor', iphone, 'iPhone 15').expect(200)).body;
    expect(r).toMatchObject({ enabled: true, devices: [{ id: r.device, name: 'iPhone 15', gone: false }] });
    expect(JSON.stringify(r)).not.toContain(iphone.subscription.endpoint);
    await notify('supervisor');
    await service.until(1);
    expect(service.received[0]).toMatchObject({ title: 'Un signalement vous concerne', body: 'Ouvrez DerrickSafe pour voir le détail.', lang: 'fr', dir: 'ltr', urgency: 'normal', ttl: 86400 });
    expect(service.received[0].navigate).toMatch(/^https:\/\/rayenknani01\.github\.io\/safelens\/#o=alerts&d=\d+$/);
    expect(service.received[0].topic).toBeUndefined();
    expect(JSON.stringify(service.received[0])).not.toMatch(/Borma|INC-|Sami/);
    // Apple refuse une signature sans adresse de contact, ou valable plus de 24 h.
    const { aud, sub, exp } = service.received[0].claims;
    expect({ aud, sub }).toEqual({ aud: 'https://web.push.apple.com', sub: 'https://rayenknani01.github.io/safelens/' });
    expect(exp - Date.now() / 1000).toBeLessThan(24 * 3600);
    await notify('supervisor', NotificationKind.IncidentCritical);
    await service.until(2);
    expect(service.received[1]).toMatchObject({ title: 'Incident critique signalé', urgency: 'high' });
  });

  it('stays silent while the app is open, and starts again when it goes to the background', async () => {
    await link('supervisor', iphone);
    await http().get('/notifications?app=1').set(as('supervisor')).expect(200);
    await notify('supervisor');
    await service.until(0);
    await http().get('/notifications').set(as('supervisor')).expect(200); // le site web ne compte pas comme l'application
    await http().post('/notifications/away').set(as('supervisor')).expect(204);
    await notify('supervisor');
    await service.until(1);
  });

  it('rings an emergency even with the app open, and drops it when it is too old', async () => {
    await link('supervisor', iphone);
    await http().get('/notifications?app=1').set(as('supervisor')).expect(200);
    await notify('supervisor', NotificationKind.EmergencyDrill);
    await service.until(1);
    expect(service.received[0]).toMatchObject({ title: 'EXERCICE d’urgence sur votre site', body: 'Ouvrez DerrickSafe et dites si vous êtes en sécurité.', urgency: 'high', ttl: 900, topic: 'urgence' });
    expect(service.received[0].navigate).toContain('#o=drill&');
  });

  it('rings every phone of the person, in their language, and none of someone else', async () => {
    await link('inspector', iphone);
    await link('inspector', android, 'Google Pixel');
    await link('supervisor', second);
    await app.get(UsersService)['users'].findById(ids.inspector).exec().then(async (u: any) => { u.language = 'ar'; await u.save(); });
    expect((await http().post('/notifications/phone/test').set(as('inspector')).expect(200)).body).toEqual({ sent: true });
    await service.until(2);
    expect(new Set(service.received.map((r) => r.phone))).toEqual(new Set([iphone, android]));
    expect(service.received[0]).toMatchObject({ title: 'DerrickSafe: التنبيهات تعمل', lang: 'ar', dir: 'rtl' });
  });

  it('moves a phone to the last account, unlinks it, and keeps five at most', async () => {
    const a = (await link('inspector', iphone)).body;
    await link('inspector', iphone); // relié deux fois : une seule ligne
    expect((await state('inspector')).devices).toHaveLength(1);
    await link('supervisor', iphone);
    expect((await state('inspector')).devices).toEqual([]);
    await http().delete(`/notifications/phone/devices/${a.device}`).set(as('inspector')).expect(404); // plus le sien
    await http().delete('/notifications/phone/devices/nimporte').set(as('supervisor')).expect(404);
    expect((await http().delete(`/notifications/phone/devices/${a.device}`).set(as('supervisor')).expect(200)).body).toMatchObject({ enabled: false, devices: [] });
    for (let i = 0; i < 7; i++) await link('inspector', new FakePhone(), `n° ${i}`).expect(200);
    expect((await state('inspector')).devices.map((d: any) => d.name)).toEqual(['n° 6', 'n° 5', 'n° 4', 'n° 3', 'n° 2']);
  });

  it('says when a phone no longer receives, and stops writing to it', async () => {
    await link('supervisor', iphone);
    service.status = 410;
    await notify('supervisor');
    await service.until(1);
    expect(await state('supervisor')).toMatchObject({ enabled: false, devices: [{ gone: true }] });
    await link('supervisor', iphone); // l'application renvoie le même abonnement : il reste fermé
    expect((await state('supervisor')).enabled).toBe(false);
    service.status = 201;
    await notify('supervisor');
    await service.until(1);
    expect((await link('supervisor', second)).body).toMatchObject({ enabled: true, devices: [{ gone: false }] }); // l'ancien disparaît
  });

  it('tries again after a network cut', async () => {
    await link('supervisor', iphone);
    service.cuts = 2;
    await notify('supervisor', NotificationKind.EmergencyDrill);
    await service.until(1);
    service.cuts = 3; // le réseau ne revient pas : l'essai le dit
    expect((await http().post('/notifications/phone/test').set(as('supervisor'))).body).toEqual({ sent: false });
    expect((await state('supervisor')).enabled).toBe(true);
  });

  it('never breaks the action when the service fails', async () => {
    await link('supervisor', iphone);
    service.status = 500;
    await expect(notify('supervisor')).resolves.toBeUndefined();
    await service.until(3); // trois essais, puis on renonce
    await new Promise((r) => setTimeout(r, 100));
    expect((await http().get('/notifications').set(as('supervisor'))).body.unread).toBe(1);
    expect((await state('supervisor')).enabled).toBe(true); // une panne passagère ne délie rien
  });

  it('only writes to known push services', async () => {
    for (const bad of [
      'http://web.push.apple.com/x', 'https://web.push.apple.com:8443/x', 'https://web.push.apple.com.pirate.tn/x', 'https://pirate.tn/web.push.apple.com', 'https://a@web.push.apple.com/x',
      'https://127.0.0.1/x', 'https://notpush.apple.com/x', 'https://evilnotify.windows.com/x', 'file:///etc/passwd', '',
    ]) expect(isPushEndpoint(bad)).toBe(false);
    for (const ok of ['https://web.push.apple.com/x', 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-par02p.notify.windows.com/w/?token=x']) expect(isPushEndpoint(ok)).toBe(true);
    await http().post('/notifications/phone/devices').set(as('inspector')).send({ ...iphone.subscription, endpoint: 'https://127.0.0.1/x' }).expect(400);
    await http().post('/notifications/phone/devices').set(as('inspector')).send({ ...iphone.subscription, keys: { p256dh: 'x', auth: 'y' } }).expect(400);
    await http().post('/notifications/phone/devices').set(as('inspector')).send({ endpoint: iphone.subscription.endpoint }).expect(400);
    await http().post('/notifications/phone/devices').send(iphone.subscription).expect(401);
  });
});
