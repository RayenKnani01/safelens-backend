import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { DEMO_USERS } from '../src/database/demo-data';
import { seedDemoPermits } from '../src/database/demo-permits';
import { gasProblems, incompatible, PERMIT_RULES, PermitType } from '../src/permits/permit.catalog';
import { PermitsService } from '../src/permits/permits.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@123';
const MIN = 60_000, HOUR = 60 * MIN;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const GOOD = { o2: 20.9, lel: 0, h2s: 0, co: 2 };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

describe('permis de travail', () => {
  let app: INestApplication;
  let models: any;
  let service: PermitsService;
  let site: string, other: string;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const post = (who: string, path: string, body: object = {}) => http().post(`/permits${path}`).set(as(who)).send(body);
  const notes = async (who: string) => (await http().get('/notifications').set(as(who))).body.items as any[];

  beforeAll(async () => {
    ({ app, models } = await createTestApp());
    service = app.get(PermitsService);
    const sites = (await models.sites.find({}).exec()) as any[];
    [site, other] = sites.slice(0, 2).map((s) => String(s._id));
    const users = app.get(UsersService);
    for (const [name, role, siteIds] of [
      ['insp', Role.Inspector, [site]], ['colleague', Role.Inspector, [site]], ['stranger', Role.Inspector, [other]],
      ['sup', Role.Supervisor, [site]], ['farsup', Role.Supervisor, [other]], ['hse', Role.HseManager, []], ['viewer', Role.Viewer, []],
    ] as [string, Role, string[]][]) {
      const u = await users.create({ fullName: `${name} Test`, email: `${name}@test.tn`, password: PASSWORD, role, siteIds });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterAll(() => app.close());
  beforeEach(() => { models.permits.docs = []; models.notifications.docs = []; models.incidents.docs = []; });

  const form = (over: object = {}) => ({
    type: 'height', title: 'Peinture du bac T-101', siteId: site, place: 'Bac T-101', startAt: at(-5 * MIN), endAt: at(6 * HOUR), workers: ['Ali Trabelsi', 'Ali Trabelsi', ' '], ...over,
  });
  const ask = async (over: object = {}, who = 'insp') => (await post(who, '', form(over)).expect(201)).body;
  const allOk = (p: any, list: 'checks' | 'closing' = 'checks') => ({ checks: p[list].map((c: any) => ({ key: c.key, value: 'ok' })) });
  const granted = async (over: object = {}) => {
    const p = await ask(over);
    const s = (await post('sup', `/${p.id}/approve`).expect(200)).body;
    return s.status === 'hse_review' ? (await post('hse', `/${p.id}/approve`).expect(200)).body : s;
  };
  const active = async (over: object = {}) => {
    const p = await granted(over);
    if (p.gasRequired) await post('insp', `/${p.id}/gas-tests`, GOOD).expect(200);
    return (await post('insp', `/${p.id}/start`, allOk(p)).expect(200)).body;
  };

  describe('règles', () => {
    it('chaque type a des précautions critiques et des clés uniques', () => {
      expect(PERMIT_RULES.map((r) => r.type).sort()).toEqual(Object.values(PermitType).sort());
      for (const r of PERMIT_RULES) for (const l of [r.checks, r.closing]) {
        expect(new Set(l.map((c) => c.key)).size).toBe(l.length);
        expect(l.some((c) => c.critical)).toBe(true);
      }
    });

    it('limites de gaz : OSHA pour O2 et LIE, NIOSH pour H2S et CO, 22 % d’O2 au plus à chaud', () => {
      const t = PermitType.ConfinedSpace;
      expect(gasProblems(t, GOOD)).toEqual([]);
      expect(gasProblems(t, { ...GOOD, o2: 19.5 })).toEqual([]);
      expect(gasProblems(t, { ...GOOD, o2: 19.4 })[0]).toContain('oxygène trop bas (19,4 %');
      expect(gasProblems(t, { ...GOOD, o2: 23.6 })[0]).toContain('trop haut');
      expect(gasProblems(t, { ...GOOD, o2: 22.5 })).toEqual([]);
      expect(gasProblems(PermitType.HotWork, { ...GOOD, o2: 22.5 })).toHaveLength(1);
      expect(gasProblems(t, { ...GOOD, lel: 9.9 })).toEqual([]);
      expect(gasProblems(t, { o2: 18, lel: 10, h2s: 10, co: 35 })).toHaveLength(4);
    });

    it('un levage gêne tout le monde, une flamme gêne un espace confiné', () => {
      expect(incompatible(PermitType.Lifting, PermitType.Height)).toBe(true);
      expect(incompatible(PermitType.ConfinedSpace, PermitType.HotWork)).toBe(true);
      expect(incompatible(PermitType.Height, PermitType.Electrical)).toBe(false);
    });
  });

  it('parcours complet : demande, signature, départ, restitution, clôture', async () => {
    const p = await ask({ extraChecks: ['Alarme du bac inhibée'] });
    expect(p).toMatchObject({ status: 'requested', waitingFor: 'supervisor', workers: ['Ali Trabelsi'], requester: { id: ids.insp }, holder: { id: ids.insp } });
    expect(p.reference).toMatch(/^PT-\d{4}-0001$/);
    expect(p.checks.at(-1)).toMatchObject({ key: 'extra_1', text: 'Alarme du bac inhibée', critical: true });
    // Le superviseur du site est prévenu, pas celui d'un autre site.
    expect((await notes('sup'))[0]).toMatchObject({ kind: 'permit_to_approve', targetId: p.id });
    expect(await notes('farsup')).toHaveLength(0);

    await post('insp', `/${p.id}/start`, allOk(p)).expect(403); // pas encore signé
    await post('farsup', `/${p.id}/approve`).expect(403); // superviseur d'un autre site
    const ok = (await post('sup', `/${p.id}/approve`, { comment: 'Vu sur place' }).expect(200)).body;
    expect(ok).toMatchObject({ status: 'approved', supervisor: { id: ids.sup }, hse: null });
    expect((await notes('insp'))[0].kind).toBe('permit_approved');

    await post('sup', `/${p.id}/start`, allOk(p)).expect(403); // seul le responsable des travaux commence
    const go = (await post('insp', `/${p.id}/start`, allOk(p)).expect(200)).body;
    expect(go.status).toBe('active');
    expect(go.checks.every((c: any) => c.value === 'ok')).toBe(true);
    await post('insp', `/${p.id}/cancel`).expect(403); // commencé : on le rend

    await post('sup', `/${p.id}/close`, { accepted: true }).expect(403); // pas encore rendu
    const back = (await post('insp', `/${p.id}/hand-back`, allOk(p, 'closing')).expect(200)).body;
    expect(back.status).toBe('handed_back');
    expect((await notes('sup'))[0].kind).toBe('permit_to_close');
    await post('insp', `/${p.id}/close`, { accepted: true }).expect(403);

    // Zone refusée : il faut expliquer, et tout reconfirmer.
    await post('sup', `/${p.id}/close`, { accepted: false }).expect(400);
    const no = (await post('sup', `/${p.id}/close`, { accepted: false, comment: 'Échafaudage encore en place' }).expect(200)).body;
    expect(no.status).toBe('suspended');
    expect(no.closing.every((c: any) => c.value === '')).toBe(true);
    await post('insp', `/${p.id}/hand-back`, allOk(p, 'closing')).expect(200);
    const end = (await post('sup', `/${p.id}/close`, { accepted: true }).expect(200)).body;
    expect(end).toMatchObject({ status: 'closed', closedAt: expect.any(String) });
    expect(end.events.map((e: any) => e.event)).toEqual(['requested', 'supervisor_signed', 'started', 'handed_back', 'hand_back_refused', 'handed_back', 'closed']);
    expect(Object.values(end.can).some(Boolean)).toBe(false);
    await post('sup', `/${p.id}/suspend`, { reason: 'Trop tard' }).expect(400);
  });

  it('deux signatures de deux personnes pour les travaux les plus dangereux', async () => {
    const p = await ask({ type: 'hot_work', title: 'Soudure de la bride B-12' });
    expect((await post('sup', `/${p.id}/approve`).expect(200)).body).toMatchObject({ status: 'hse_review', waitingFor: 'hse' });
    await post('sup', `/${p.id}/approve`).expect(403);
    await post('farsup', `/${p.id}/approve`).expect(403);
    expect((await notes('hse'))[0].kind).toBe('permit_to_approve');
    expect((await post('hse', `/${p.id}/approve`).expect(200)).body).toMatchObject({ status: 'approved', supervisor: { id: ids.sup }, hse: { id: ids.hse } });

    const q = await ask({ type: 'hot_work', title: 'Soudure de la bride B-13' });
    await post('hse', `/${q.id}/approve`).expect(200);
    await post('hse', `/${q.id}/approve`).expect(403); // la même personne ne signe pas deux fois
  });

  it('personne ne signe son propre permis', async () => {
    const p = await ask({ title: 'Demande du superviseur' }, 'sup');
    expect(p.can.approve).toBe(false);
    await post('sup', `/${p.id}/approve`).expect(403);
    const q = await ask({ holderId: ids.sup });
    await post('sup', `/${q.id}/approve`).expect(403);
    await post('hse', `/${q.id}/approve`).expect(200);
  });

  it('précautions : tout confirmer, le critique est obligatoire, « sans objet » s’explique', async () => {
    const p = await granted();
    const but = (key: string, over: object | null) => ({
      checks: p.checks.filter((c: any) => over || c.key !== key).map((c: any) => (c.key === key ? { key, ...over } : { key: c.key, value: 'ok' })),
    });
    expect((await post('insp', `/${p.id}/start`, but('harness', null)).expect(400)).body.message).toContain('Harnais');
    expect((await post('insp', `/${p.id}/start`, but('harness', { value: 'na', comment: 'non' })).expect(400)).body.message).toContain('Obligatoire');
    expect((await post('insp', `/${p.id}/start`, but('weather', { value: 'na' })).expect(400)).body.message).toContain('sans objet');
    await post('insp', `/${p.id}/start`, but('weather', { value: 'na', comment: 'Travail à l’intérieur' })).expect(200);
  });

  it('gaz : mesure récente et conforme avant de commencer ; hors limites, le travail s’arrête', async () => {
    const p = await granted({ type: 'confined_space', title: 'Nettoyage du ballon V-3', isolations: 'Vannes 1 et 2 fermées, cadenas 14' });
    expect(p).toMatchObject({ gasRequired: true, gasReady: false });
    expect((await post('insp', `/${p.id}/start`, allOk(p)).expect(400)).body.message).toContain('mesure de gaz');
    await post('insp', `/${p.id}/gas-tests`, { ...GOOD, h2s: 14 }).expect(200);
    expect((await post('insp', `/${p.id}/start`, allOk(p)).expect(400)).body.message).toContain('H2S');
    await post('insp', `/${p.id}/gas-tests`, GOOD).expect(200);
    models.permits.docs[0].gasTests.at(-1).at = new Date(Date.now() - 61 * MIN);
    await post('insp', `/${p.id}/start`, allOk(p)).expect(400); // trop ancienne
    await post('insp', `/${p.id}/gas-tests`, GOOD).expect(200);
    await post('insp', `/${p.id}/start`, allOk(p)).expect(200);

    models.notifications.docs = [];
    const stop = (await post('insp', `/${p.id}/gas-tests`, { ...GOOD, lel: 12 }).expect(200)).body;
    expect(stop).toMatchObject({ status: 'suspended', gasReady: false });
    for (const who of ['sup', 'hse']) expect((await notes(who))[0]).toMatchObject({ kind: 'permit_suspended', title: expect.stringContaining('Travail arrêté') });
    await post('insp', `/${p.id}/resume`).expect(403); // pas par le responsable des travaux
    await post('sup', `/${p.id}/resume`).expect(400); // nouvelle mesure d'abord
    await post('insp', `/${p.id}/gas-tests`, GOOD).expect(200);
    expect((await post('sup', `/${p.id}/resume`, { comment: 'Ventilation ajoutée' }).expect(200)).body.status).toBe('active');
    await post('insp', `/${p.id}/gas-tests`, { o2: 'abc', lel: 0, h2s: 0, co: 0 }).expect(400);
  });

  it('toute personne du site peut arrêter le travail, la direction ne fait que lire', async () => {
    const p = await active();
    await http().get(`/permits/${p.id}`).set(as('stranger')).expect(404);
    await post('stranger', `/${p.id}/suspend`, { reason: 'Danger' }).expect(404);
    await http().get(`/permits/${p.id}`).set(as('viewer')).expect(200);
    await post('viewer', `/${p.id}/suspend`, { reason: 'Danger' }).expect(403);
    await post('colleague', `/${p.id}/suspend`, { reason: '' }).expect(400);
    expect((await post('colleague', `/${p.id}/suspend`, { reason: 'Rafales de vent' }).expect(200)).body.status).toBe('suspended');
    expect((await notes('insp'))[0]).toMatchObject({ kind: 'permit_suspended', body: 'Rafales de vent' });
    await post('viewer', '', form()).expect(403);
  });

  it('travaux simultanés : signalés, et la coordination s’écrit avant de signer', async () => {
    const tank = await ask({ type: 'confined_space', title: 'Visite du ballon V-3', isolations: 'Vanne 1' });
    const far = await ask({ type: 'lifting', title: 'Levage ailleurs', siteId: other });
    const later = await ask({ type: 'lifting', title: 'Levage de demain', startAt: at(24 * HOUR), endAt: at(26 * HOUR) });
    const paint = await ask({ title: 'Peinture du bac' });
    await models.incidents.create({ reference: 'INC-1', title: 'Fuite de gaz', severity: 'critical', status: 'approved', siteId: (await models.sites.findById(site).exec())._id, occurredAt: new Date() });
    const weld = await ask({ type: 'hot_work', title: 'Soudure du support' });
    expect(weld.conflicts.map((c: any) => [c.id, c.incompatible]).sort()).toEqual([[tank.id, true], [paint.id, false]].sort());
    expect([far.id, later.id].some((id) => weld.conflicts.find((c: any) => c.id === id))).toBe(false);
    expect(weld.openIncidents).toEqual([expect.objectContaining({ reference: 'INC-1' })]);
    expect((await post('sup', `/${weld.id}/approve`).expect(400)).body.message).toContain(tank.reference);
    await post('sup', `/${weld.id}/approve`, { comment: 'Soudure après la sortie de l’équipe du ballon' }).expect(200);
  });

  it('refus et annulation', async () => {
    const p = await ask();
    await post('sup', `/${p.id}/reject`, {}).expect(400);
    expect((await post('sup', `/${p.id}/reject`, { reason: 'Vent trop fort' }).expect(200)).body.status).toBe('rejected');
    expect((await notes('insp'))[0]).toMatchObject({ kind: 'permit_rejected', body: 'Vent trop fort' });
    const q = await ask();
    await post('colleague', `/${q.id}/cancel`).expect(403);
    expect((await post('insp', `/${q.id}/cancel`).expect(200)).body.status).toBe('cancelled');
  });

  it('rappel avant la fin, puis arrêt automatique ; la zone reste à rendre', async () => {
    const p = await active({ endAt: at(20 * MIN) });
    const idle = await ask({ endAt: at(20 * MIN) });
    models.notifications.docs = [];
    expect(await service.sweep()).toEqual({ reminded: 1, expired: 0 });
    expect(await service.sweep()).toEqual({ reminded: 0, expired: 0 }); // un seul rappel
    expect((await notes('insp'))[0].kind).toBe('permit_expiring');

    expect(await service.sweep(new Date(Date.now() + 21 * MIN))).toEqual({ reminded: 0, expired: 2 });
    const d = (await http().get(`/permits/${p.id}`).set(as('insp'))).body;
    expect(d).toMatchObject({ status: 'expired', overdue: true, can: { handBack: true, start: false } });
    expect(d.events.at(-1)).toMatchObject({ event: 'expired', by: null });
    expect((await http().get(`/permits/${idle.id}`).set(as('insp'))).body).toMatchObject({ status: 'expired', overdue: false, can: { handBack: false } });
    expect((await notes('sup'))[0]).toMatchObject({ kind: 'permit_expired', title: expect.stringContaining('arrêtez le travail') });

    const open = (await http().get('/permits?state=open').set(as('sup'))).body.map((x: any) => x.id);
    expect(open).toEqual([p.id]);
    expect((await http().get('/permits?state=done').set(as('sup'))).body.map((x: any) => x.id)).toEqual([idle.id]);
    await post('insp', `/${p.id}/hand-back`, allOk(p, 'closing')).expect(200);
    await post('sup', `/${p.id}/close`, { accepted: true }).expect(200);
  });

  it('refuse les demandes incohérentes', async () => {
    const bad = async (over: object, text: string) => expect(String((await post('insp', '', form(over)).expect(400)).body.message)).toContain(text);
    await bad({ endAt: at(13 * HOUR) }, '12 heures');
    await bad({ endAt: at(-10 * MIN) }, 'après l’heure de début');
    await bad({ startAt: at(-5 * HOUR), endAt: at(-HOUR) }, 'déjà passés');
    await bad({ type: 'electrical' }, 'consignations');
    await bad({ workers: [' '] }, 'intervenant');
    await bad({ holderId: ids.viewer }, 'Responsable des travaux');
    await bad({ siteId: '65f000000000000000000000' }, 'Site inconnu');
    await bad({ type: 'magic' }, 'type');
    const early = await granted({ startAt: at(3 * HOUR) });
    expect((await post('insp', `/${early.id}/start`, allOk(early)).expect(400)).body.message).toContain('Trop tôt');
  });

  it('un envoi répété par le téléphone ne crée qu’un permis', async () => {
    const clientUuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const a = await ask({ clientUuid }), b = await ask({ clientUuid });
    expect(b.id).toBe(a.id);
    expect(models.permits.docs).toHaveLength(1);
  });

  it('liste : les miens et ceux de mes sites ; tout pour le superviseur', async () => {
    const mine = await ask();
    const far = await ask({ siteId: other });
    const list = async (who: string, q = '') => (await http().get(`/permits${q}`).set(as(who)).expect(200)).body.map((p: any) => p.id).sort();
    expect(await list('insp')).toEqual([mine.id, far.id].sort());
    expect(await list('colleague')).toEqual([mine.id]);
    expect(await list('stranger')).toEqual([far.id]);
    expect(await list('sup')).toHaveLength(2);
    expect(await list('sup', '?scope=mine')).toEqual([]);
    expect(await list('sup', `?siteId=${other}&type=height`)).toEqual([far.id]);
    await http().get('/permits?state=x').set(as('sup')).expect(400);
  });

  it('photos et PDF avec QR code', async () => {
    const p = await active();
    const add = (who: string, buf: Buffer, stage = 'after') => http().post(`/permits/${p.id}/photos`).set(as(who)).field('stage', stage).attach('file', buf, 'a.jpg');
    const ph = (await add('insp', JPEG).expect(201)).body;
    await add('sup', JPEG).expect(403);
    await add('insp', Buffer.from('texte')).expect(400);
    await add('insp', JPEG, 'autre').expect(400);
    await http().get(ph.url).set(as('sup')).expect(200).expect('Content-Type', /jpeg/);
    await http().get(ph.url).set(as('stranger')).expect(404);
    const pdf = await http().get(`/permits/${p.id}/pdf`).set(as('sup')).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (x: Buffer) => c.push(x)); r.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(pdf.headers['content-disposition']).toContain('PT-');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    if (process.env.PERMIT_PDF_OUT) require('fs').writeFileSync(process.env.PERMIT_PDF_OUT, pdf.body);
  });
});

it('les permis de démonstration passent par le vrai parcours', async () => {
  const { app, models } = await createTestApp();
  const users = app.get(UsersService);
  const siteIds = (await models.sites.find({}).exec()).slice(0, 2).map((s: any) => String(s._id));
  for (const [fullName, email, role] of DEMO_USERS) await users.create({ fullName, email, password: PASSWORD, role, siteIds });
  expect(await seedDemoPermits(users, app.get(PermitsService))).toBe(4);
  expect(models.permits.docs.map((p) => p.status)).toEqual(['requested', 'approved', 'active', 'handed_back']);
  await app.close();
});
