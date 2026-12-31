import { INestApplication } from '@nestjs/common';
import { rmSync } from 'fs';
import { Types } from 'mongoose';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { AiDraftService } from '../src/incidents/ai/ai-draft.service';
import { AutoEvacuationService } from '../src/incidents/ai/auto-evacuation.service';
import { MediaService } from '../src/incidents/media/media.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp, FakeAi, FakeTranscriber } from './test-app';

const PASSWORD = 'Secret@2026';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);

describe('Automatic evacuation', () => {
  let app: INestApplication;
  let models: Awaited<ReturnType<typeof createTestApp>>['models'];
  let ai: FakeAi, transcriber: FakeTranscriber, storageDir: string, site: any, other: any;
  const ids: Record<string, string> = {}, tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const inbox = async (who: string) => (await http().get('/notifications').set(as(who)).expect(200)).body.items as any[];
  const active = async (who = 'karim') => (await http().get('/emergencies/active').set(as(who)).expect(200)).body as any[];
  const read = async (id: string, who = 'sami') => (await http().get(`/incidents/${id}`).set(as(who)).expect(200)).body;
  const decide = (who: string, id: string, body: object) => http().post(`/incidents/${id}/evacuation`).set(as(who)).send(body);
  const settle = async () => {
    await Promise.all([...app.get(MediaService).running]);
    await Promise.all([...app.get(AiDraftService).running]);
  };
  /** Rapport avec photo et note vocale, puis analyse. */
  const report = async (note: string, body: object = { siteId: String(site._id) }, who = 'sami') => {
    transcriber.text = note;
    const id = (await http().post('/incidents').set(as(who)).send(body).expect(201)).body.id;
    await http().post(`/incidents/${id}/media`).set(as(who)).attach('file', JPEG, { filename: 'p.jpg', contentType: 'image/jpeg' }).expect(201);
    await http().post(`/incidents/${id}/media`).set(as(who)).attach('file', Buffer.alloc(800, 3), { filename: 'n.m4a', contentType: 'audio/mp4' }).expect(201);
    await settle();
    await http().post(`/incidents/${id}/ai-draft`).set(as(who)).expect(202);
    await settle();
    return id as string;
  };
  const settings = (patch: object) => {
    models.settings.docs.length = 0;
    models.settings.docs.push({ _id: 'app', ...patch });
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  beforeEach(async () => {
    ({ app, models, ai, transcriber, storageDir } = await createTestApp());
    ai.detections = [{ label: 'fire', confidence: 0.9, box: [0.1, 0.1, 0.2, 0.2] }];
    ai.proposal = { ...ai.proposal, title: 'Feu au bac 3', description: 'Flammes au pied du bac.', type: 'fire', probability: 4, consequence: 5 };
    const located = models.sites.docs.filter((s: any) => s.lat != null).sort((a: any, b: any) => a.lat - b.lat);
    [site, other] = [located[0], located[located.length - 1]];
    for (const [name, role, sites] of [
      ['sami', Role.Inspector, [site]], ['amira', Role.Inspector, [site]], ['deux', Role.Inspector, [site, other]], ['karim', Role.Supervisor, [site]], ['loin', Role.Supervisor, [other]], ['hse', Role.HseManager, []],
    ] as [string, Role, any[]][]) {
      const u = await app.get(UsersService).create({ fullName: name, email: `${name}@test.tn`, password: PASSWORD, role, siteIds: sites.map((s) => String(s._id)) });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterEach(async () => {
    await settle();
    await app.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  it('counts down on the server, then evacuates the site and rings for everyone, the reporter too', async () => {
    settings({ autoEvacuationDelay: 0.6 });
    const id = await report('Il y a le feu au bac 3');
    expect((await read(id)).evacuation).toMatchObject({ status: 'counting', kind: 'fire', siteId: String(site._id), siteName: site.name, emergencyId: null });
    expect(await active()).toEqual([]);
    await wait(900);
    const [e] = await active();
    expect(e).toMatchObject({ type: 'evacuation', auto: true, evacuate: true, drill: false, kind: 'fire', message: 'Feu au bac 3', startedBy: { id: ids.sami } });
    expect((await read(id)).evacuation).toMatchObject({ status: 'started', emergencyId: e.id, secondsLeft: 0 });
    for (const who of ['sami', 'amira', 'karim', 'hse']) {
      const n = (await inbox(who)).find((x) => x.kind === 'emergency_started');
      expect(n.title).toBe(`URGENCE · ${site.name} : évacuez`);
      expect(n.body).toContain('Lancée automatiquement après le rapport de sami');
      expect(n.body).toContain('أخلوا المكان الآن');
    }
    expect(await inbox('loin')).toEqual([]);
    await decide('sami', id, { action: 'cancel' }).expect(409); // trop tard : elle se termine depuis l'alerte
  });

  it('can be cancelled by the reporter, and the leads are told', async () => {
    settings({ autoEvacuationDelay: 0.6 });
    const id = await report('Il y a le feu au bac 3');
    await decide('amira', id, { action: 'cancel' }).expect(403);
    expect((await decide('sami', id, { action: 'cancel' }).expect(200)).body.evacuation.status).toBe('cancelled');
    await wait(900);
    expect(await active()).toEqual([]);
    expect((await inbox('hse')).map((n) => n.title)).toEqual([`Évacuation annulée · ${site.name} : feu signalé`]);
    expect((await inbox('karim')).map((n) => n.title)).toEqual([`Évacuation annulée · ${site.name} : feu signalé`]);
    // Une nouvelle analyse du même rapport ne redemande pas.
    await http().post(`/incidents/${id}/ai-draft`).set(as('sami')).expect(202);
    await settle();
    expect((await read(id)).evacuation.status).toBe('cancelled');
  });

  it('starts at once when asked, and closes the exits near the danger', async () => {
    const zone = { _id: new Types.ObjectId(), name: 'Bacs', x: 0.3, y: 0.7, removed: false };
    Object.assign(site, {
      plan: { width: 2600, height: 1574 }, zones: [zone],
      markers: [['Escalier 1', 0.28, 0.8], ['Escalier 2', 0.69, 0.65], ['Escalier 3', 0.29, 0.26]].map(([label, x, y]) => ({ _id: new Types.ObjectId(), kind: 'exit', label, x, y })),
    });
    const id = await report('Il y a le feu au bac 3, zone Bacs');
    models.incidents.docs.find((d: any) => String(d._id) === id).zoneId = zone._id;
    await decide('sami', id, { action: 'now' }).expect(200);
    const [e] = await active();
    expect(e.avoid).toEqual([{ label: 'Escalier 1', x: 0.28, y: 0.8 }]);
    expect((await inbox('amira'))[0].body).toContain('Escalier 1');
  });

  it('asks which site when it cannot know, then counts', async () => {
    settings({ autoEvacuationDelay: 30 });
    const id = await report('Il y a le feu au bac 3', {}, 'deux');
    expect((await read(id, 'deux')).evacuation).toMatchObject({ status: 'asking', siteId: null });
    expect((await http().get('/incidents/evacuation/mine').set(as('deux')).expect(200)).body.map((i: any) => i.id)).toEqual([id]);
    await decide('deux', id, { action: 'now' }).expect(400);
    const e = (await decide('deux', id, { action: 'site', siteId: String(other._id) }).expect(200)).body.evacuation;
    expect(e).toMatchObject({ status: 'counting', siteName: other.name });
    expect(e.secondsLeft).toBeGreaterThan(28);
    // Une seule affectation : pas besoin de demander.
    expect((await read(await report('Il y a le feu au bac 3', {}, 'sami'))).evacuation).toMatchObject({ status: 'counting', siteName: site.name });
  });

  it('does nothing for a missing helmet, or when the administrator turned it off', async () => {
    settings({ autoEvacuation: false });
    expect((await read(await report('Il y a le feu au bac 3'))).evacuation).toBeNull();
    settings({});
    ai.proposal = { ...ai.proposal, type: 'ppe' };
    const helmet = await report('Un ouvrier sans casque');
    expect((await read(helmet)).evacuation).toBeNull();
    await decide('sami', helmet, { action: 'now' }).expect(400); // un inspecteur ne vide pas un site sans danger reconnu
  });

  it('never starts by itself for an old report: the person decides', async () => {
    settings({ autoEvacuationDelay: 0.1 });
    const old = (min: number) => report('Il y a le feu au bac 3', { siteId: String(site._id), occurredAt: new Date(Date.now() - min * 60_000).toISOString() });
    const [no, yes, late] = [await old(30), await old(30), await old(90)];
    await wait(300);
    expect(await active()).toEqual([]);
    expect((await read(no)).evacuation).toMatchObject({ status: 'asking', siteName: site.name });
    expect((await http().get('/incidents/evacuation/mine').set(as('sami'))).body).toEqual([]); // arrivé tard : pas d'écran surprise
    await decide('sami', no, { action: 'cancel' }).expect(200);
    expect(await inbox('hse')).toEqual([]); // rien n'allait partir
    await decide('sami', late, { action: 'now' }).expect(400);
    await decide('sami', yes, { action: 'now' }).expect(200);
    expect(await active()).toHaveLength(1);
  });

  it('turns an open SOS into an evacuation, and leaves an evacuation already running alone', async () => {
    await http().post('/emergencies').set(as('amira')).send({ type: 'sos', siteId: String(site._id) }).expect(201);
    await decide('sami', await report('Il y a le feu au bac 3'), { action: 'now' }).expect(200);
    const [e] = await active();
    expect(e).toMatchObject({ type: 'sos', evacuate: true, auto: true });
    expect((await read(await report('Le feu gagne le bac 4'))).evacuation.status).toBe('skipped');
    expect(await active()).toHaveLength(1);
  });

  it('starts again where it was after a restart of the server', async () => {
    settings({ autoEvacuationDelay: 30 });
    const id = await report('Il y a le feu au bac 3');
    const service = app.get(AutoEvacuationService);
    service.onModuleDestroy(); // le serveur s'arrête…
    models.incidents.docs.find((d: any) => String(d._id) === id).evacuation.at = new Date(Date.now() - 1000);
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    await service.onApplicationBootstrap(); // … et repart après l'heure prévue
    process.env.NODE_ENV = env;
    await wait(200);
    expect(await active()).toHaveLength(1);
  });

  it('lets only the administrator change the rule', async () => {
    await http().patch('/settings').set(as('hse')).send({ autoEvacuation: false }).expect(403);
  });
});
