import { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { DEMO_USERS } from '../src/database/demo-data';
import { seedDemoPpe } from '../src/database/demo-ppe';
import { missingPpe } from '../src/ppe/ppe.catalog';
import { forecast, PpeService } from '../src/ppe/ppe.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@123';
const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY);

describe('EPI', () => {
  let app: INestApplication;
  let models: any;
  let service: PpeService;
  let site: string, other: string;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const post = (who: string, path: string, body: object = {}) => http().post(`/ppe${path}`).set(as(who)).send(body);
  const get = async (who: string, path: string) => (await http().get(`/ppe${path}`).set(as(who)).expect(200)).body;
  const kinds = (who: string) => models.notifications.docs.filter((n: any) => String(n.userId) === ids[who]).map((n: any) => n.kind);

  beforeAll(async () => {
    ({ app, models } = await createTestApp());
    service = app.get(PpeService);
    [site, other] = ((await models.sites.find({}).exec()) as any[]).slice(0, 2).map((s) => String(s._id));
    const users = app.get(UsersService);
    for (const [name, role, siteIds] of [
      ['insp', Role.Inspector, [site]], ['stranger', Role.Inspector, [other]], ['sup', Role.Supervisor, [site]], ['farsup', Role.Supervisor, [other]],
      ['hse', Role.HseManager, []], ['viewer', Role.Viewer, []],
    ] as [string, Role, string[]][]) {
      const u = await users.create({ fullName: `${name} Test`, email: `${name}@test.tn`, password: PASSWORD, role, siteIds });
      ids[name] = String(u._id);
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });
  afterAll(() => app.close());
  beforeEach(() => { for (const m of ['ppeStock', 'ppeUnits', 'ppeIssues', 'notifications', 'incidents']) models[m].docs = []; });

  const receive = async (item: string, quantity: number, size?: string, min = 0) => {
    const s = (await post('sup', '/stock/receive', { siteId: site, item, size, quantity }).expect(200)).body;
    return min ? (await http().patch(`/ppe/stock/${s.id}`).set(as('sup')).send({ min }).expect(200)).body : s;
  };
  const ask = async (over: object = {}) => (await post('insp', '/requests', { siteId: site, item: 'gloves', size: '9', reason: 'new', ...over }).expect(201)).body;
  const unit = async (item = 'harness', serial = 'HN-1', days = 10) =>
    (await post('sup', '/units', { siteId: site, item, serial, lastCheckAt: ago(days).toISOString() }).expect(201)).body;
  const quantity = async (id: string) => (await get('sup', `/stock/${id}`)).quantity;

  it('demande, remise, confirmation : le stock suit', async () => {
    const s = await receive('gloves', 10, '9');
    const r = await ask({ quantity: 2, note: 'Paume déchirée' });
    expect(kinds('sup')).toEqual(['ppe_requested']);
    await post('insp', '/requests', { siteId: site, item: 'gloves', size: '9', reason: 'new' }).expect(409); // déjà demandé
    const g = (await post('sup', '/issues', { requestId: r.id }).expect(201)).body;
    expect(g).toMatchObject({ id: r.id, status: 'given', quantity: 2, holderName: 'insp Test', givenBy: { fullName: 'sup Test' }, replaceAt: null });
    expect(kinds('insp')).toEqual(['ppe_given']);
    await post('sup', `/issues/${g.id}/confirm`).expect(403);
    expect((await post('insp', `/issues/${g.id}/confirm`).expect(200)).body.status).toBe('held');
    expect(await get('insp', '/mine')).toHaveLength(1);
    const d = await get('insp', `/stock/${s.id}`);
    expect(d).toMatchObject({ quantity: 8 });
    expect(d.history.map((h: any) => [h.kind, h.delta, h.after, h.who])).toEqual([['given', -2, 8, 'insp Test'], ['received', 10, 10, '']]);
  });

  it('une demande ne se traite qu’une fois', async () => {
    const s = await receive('gloves', 10, '9');
    const r = await ask();
    const res = await Promise.all([post('sup', '/issues', { requestId: r.id }), post('hse', '/issues', { requestId: r.id })]);
    expect(res.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(await quantity(s.id)).toBe(9);
    await post('sup', `/requests/${r.id}/refuse`, { reason: 'Trop tard' }).expect(409);
  });

  it('stock insuffisant : rien ne sort et la demande reste ouverte', async () => {
    const s = await receive('gloves', 1, '9');
    const r = await ask({ quantity: 3 });
    const e = (await post('sup', '/issues', { requestId: r.id }).expect(400)).body;
    expect(e.message).toBe('Stock insuffisant : Gants, taille 9, il en reste 1.');
    expect(await quantity(s.id)).toBe(1);
    expect((await get('insp', '/mine'))[0]).toMatchObject({ status: 'requested', quantity: 3, givenAt: null });
    // Une autre taille ou moins de pièces : la même demande aboutit.
    expect((await post('sup', '/issues', { requestId: r.id, quantity: 1 }).expect(201)).body).toMatchObject({ status: 'given', quantity: 1 });
  });

  it('un envoi répété ne sort pas deux fois le stock', async () => {
    const s = await receive('helmet', 5);
    const body = { siteId: site, item: 'helmet', holderName: 'Ali Trabelsi', clientUuid: '3f2504e0-4f89-41d3-9a0c-0305e82c3301' };
    const a = (await post('sup', '/issues', body).expect(201)).body, b = (await post('sup', '/issues', body).expect(201)).body;
    expect(a.id).toBe(b.id);
    expect(await quantity(s.id)).toBe(4);
    // Sans compte, personne ne confirme : la remise vaut réception. Le casque se remplace au bout de 5 ans.
    expect(a).toMatchObject({ status: 'held', holderId: null });
    expect(new Date(a.replaceAt).getFullYear()).toBe(new Date().getFullYear() + 5);
  });

  it('chacun à sa place', async () => {
    const s = await receive('gloves', 10, '9');
    await post('insp', '/stock/receive', { siteId: site, item: 'helmet', quantity: 5 }).expect(403);
    await post('farsup', '/stock/receive', { siteId: site, item: 'helmet', quantity: 5 }).expect(403);
    await post('farsup', `/stock/${s.id}/count`, { quantity: 1, comment: 'Test' }).expect(403);
    await post('viewer', '/requests', { siteId: site, item: 'helmet', reason: 'new' }).expect(403);
    await http().get(`/ppe/overview?siteId=${site}`).set(as('stranger')).expect(403);
    await http().get(`/ppe/stock/${s.id}`).set(as('stranger')).expect(404);
    expect((await get('stranger', '/overview')).stock).toEqual([]);
    expect((await get('viewer', '/overview')).stock).toHaveLength(1);
    await http().get('/ppe/order.xlsx').set(as('insp')).expect(403);
    const r = await ask();
    await post('stranger', `/requests/${r.id}/cancel`).expect(403);
    expect((await post('insp', `/requests/${r.id}/cancel`).expect(200)).body.status).toBe('cancelled');
  });

  it('un inspecteur ne voit pas les EPI des autres', async () => {
    await receive('helmet', 5);
    await post('sup', '/issues', { siteId: site, item: 'helmet', holderName: 'Ali Trabelsi' }).expect(201);
    expect((await get('insp', '/overview')).issues).toEqual([]);
    expect((await get('sup', '/overview')).issues).toHaveLength(1);
  });

  it('tailles et quantités vérifiées', async () => {
    expect((await post('sup', '/stock/receive', { siteId: site, item: 'gloves', quantity: 5 }).expect(400)).body.message).toContain('Choisissez une taille');
    await post('sup', '/stock/receive', { siteId: site, item: 'gloves', size: '9', quantity: 0 }).expect(400);
    await post('sup', '/stock/receive', { siteId: site, item: 'harness', quantity: 2 }).expect(400); // pièce par pièce
    await post('sup', '/units', { siteId: site, item: 'gloves', serial: 'X-1' }).expect(400);
    await post('sup', '/issues', { siteId: site, item: 'helmet' }).expect(400); // à qui ?
  });

  it('stock bas : une alerte au passage du seuil, pas à chaque remise', async () => {
    await receive('helmet', 5, undefined, 3);
    const give = () => post('sup', '/issues', { siteId: site, item: 'helmet', holderName: 'Ali Trabelsi' }).expect(201);
    await give();
    expect(kinds('hse')).toEqual([]);
    await give();
    await give();
    expect(kinds('hse')).toEqual(['ppe_low_stock']);
    const [line] = (await get('sup', '/overview')).stock;
    // 3 casques en 14 jours au moins : 6,4 par mois ; il en reste 2, soit 9 jours.
    expect(line).toMatchObject({ quantity: 2, low: true, perMonth: 6.4, daysLeft: 9, toOrder: 14 });
  });

  it('inventaire : l’écart est gardé, un stock qui bouge entre-temps est signalé', async () => {
    const s = await receive('helmet', 10);
    await post('sup', `/stock/${s.id}/count`, { quantity: 7 }).expect(400); // raison obligatoire
    await post('sup', `/stock/${s.id}/count`, { quantity: 7, comment: 'Inventaire de fin d’année' }).expect(200);
    expect((await get('sup', `/stock/${s.id}`)).history[0]).toMatchObject({ kind: 'counted', delta: -3, after: 7, comment: 'Inventaire de fin d’année' });
  });

  it('retour : le bon état revient au stock, l’usé non', async () => {
    const h = await receive('helmet', 5);
    const give = async (item: string, size?: string) => (await post('sup', '/issues', { siteId: site, item, size, holderName: 'Ali Trabelsi' }).expect(201)).body;
    await post('sup', `/issues/${(await give('helmet')).id}/return`, { state: 'good' }).expect(200);
    expect(await quantity(h.id)).toBe(5);
    const worn = await give('helmet');
    await post('sup', `/issues/${worn.id}/return`, { state: 'worn' }).expect(400); // expliquer
    await post('sup', `/issues/${worn.id}/return`, { state: 'worn', comment: 'Choc' }).expect(200);
    await post('sup', `/issues/${worn.id}/return`, { state: 'good' }).expect(409);
    expect(await quantity(h.id)).toBe(4);
    await receive('gloves', 5, '9');
    expect((await post('sup', `/issues/${(await give('gloves', '9')).id}/return`, { state: 'good' }).expect(400)).body.message).toContain('ne se redonne pas');
  });

  it('remplacer un EPI usé clôt l’ancien', async () => {
    await receive('boots', 5, '42');
    const first = (await post('sup', '/issues', { siteId: site, item: 'boots', size: '42', holderId: ids.insp }).expect(201)).body;
    const r = await ask({ item: 'boots', size: '42', reason: 'worn', note: 'Semelle décollée', replacesId: first.id });
    await post('sup', '/issues', { requestId: r.id }).expect(201);
    const mine = await get('insp', '/mine');
    expect(mine.map((i: any) => i.status).sort()).toEqual(['given', 'worn']);
    await post('insp', '/requests', { siteId: site, item: 'boots', size: '42', reason: 'worn', replacesId: first.id }).expect(400);
  });

  it('harnais : pas de remise sans contrôle valable, ni deux fois', async () => {
    const late = await unit('harness', 'HN-9', 200);
    expect(late.state).toBe('overdue');
    const give = (unitId: string, who = 'Ali Trabelsi') => post('sup', '/issues', { siteId: site, item: 'harness', unitId, holderName: who });
    expect((await give(late.id).expect(400)).body.message).toBe('N° HN-9 doit être contrôlé avant d’être remis');
    await post('sup', '/issues', { siteId: site, item: 'harness', holderName: 'Ali Trabelsi' }).expect(400); // quelle pièce ?
    await post('sup', `/units/${late.id}/checks`, { ok: false }).expect(400); // décrire le défaut
    expect((await post('sup', `/units/${late.id}/checks`, { ok: true }).expect(200)).body.state).toBe('ok');
    expect((await give(late.id).expect(201)).body.serial).toBe('HN-9');
    expect((await give(late.id, 'Karim Ayari').expect(409)).body.message).toContain('déjà chez quelqu’un');
    expect((await get('sup', '/overview')).units[0]).toMatchObject({ serial: 'HN-9', holderName: 'Ali Trabelsi' });
    await post('sup', '/units', { siteId: site, item: 'harness', serial: 'HN-9' }).expect(409);
  });

  it('contrôle refusé : la personne qui porte l’équipement est prévenue tout de suite', async () => {
    const u = await unit();
    const g = (await post('sup', '/issues', { siteId: site, item: 'harness', unitId: u.id, holderId: ids.insp }).expect(201)).body;
    expect((await post('sup', `/units/${u.id}/checks`, { ok: false, comment: 'Couture coupée' }).expect(200)).body).toMatchObject({ state: 'out', holderName: 'insp Test' });
    expect(kinds('insp')).toEqual(['ppe_given', 'ppe_unsafe']);
    await post('sup', `/issues/${g.id}/return`, { state: 'good' }).expect(200);
    expect((await post('sup', '/issues', { siteId: site, item: 'harness', unitId: u.id, holderName: 'Ali' }).expect(400)).body.message).toContain('hors service');
  });

  it('rappels : une fois avant, une fois en retard', async () => {
    const u = await unit('harness', 'HN-2', 175);
    await unit('harness', 'HN-3', 5);
    await post('sup', '/issues', { siteId: site, item: 'harness', unitId: u.id, holderId: ids.insp }).expect(201);
    await receive('helmet', 3);
    await post('sup', '/issues', { siteId: site, item: 'helmet', holderId: ids.insp, replaceAt: new Date(Date.now() + 20 * DAY).toISOString() }).expect(201);
    models.notifications.docs = [];
    expect(await service.sweep()).toEqual({ renewals: 1, checks: 1, overdue: 0 });
    expect(await service.sweep()).toEqual({ renewals: 0, checks: 0, overdue: 0 });
    expect(kinds('insp')).toEqual(['ppe_renewal']);
    expect(await service.sweep(new Date(Date.now() + 15 * DAY))).toEqual({ renewals: 0, checks: 0, overdue: 1 });
    expect(await service.sweep(new Date(Date.now() + 15 * DAY))).toEqual({ renewals: 0, checks: 0, overdue: 0 });
    expect(kinds('insp')).toEqual(['ppe_renewal', 'ppe_unsafe']);
  });

  it('ce que l’IA et les agents signalent est comparé au stock', async () => {
    expect(missingPpe('Agent sans casque', 'Il ne porte pas de gants', ['no_vest', 'person'])).toEqual(['vest', 'helmet', 'gloves']);
    expect(missingPpe('Casque anti-bruit absent', '', [])).toEqual(['ear']);
    await receive('helmet', 2);
    const report = (over: object = {}) => models.incidents.create({
      type: 'ppe', status: 'submitted', title: 'Agent sans casque', description: '', siteId: models.sites.docs[0]._id, occurredAt: ago(3), aiDraft: { status: 'done', detections: [{ label: 'no_vest' }] }, ...over,
    });
    await report();
    await report({ aiDraft: { status: 'none' } });
    await report({ status: 'draft' });
    await report({ occurredAt: ago(60) });
    await report({ type: 'leak' });
    expect((await get('sup', '/overview')).missing.map((m: any) => [m.item, m.reports, m.inStock])).toEqual([['helmet', 2, 2], ['vest', 1, 0]]);
  });

  it('prévision : pas de rythme inventé sans remise', () => {
    const move = (kind: string, delta: number, days: number) => ({ kind, delta, at: ago(days), by: null, who: '', comment: '' }) as any;
    expect(forecast({ quantity: 20, min: 5, moves: [move('received', 20, 80)] })).toEqual({ low: false, perMonth: 0, daysLeft: null, toOrder: 0 });
    // 45 remises en 90 jours, puis une ancienne, hors période.
    const moves = [move('received', 100, 120), move('given', -10, 110), move('given', -45, 30)];
    expect(forecast({ quantity: 45, min: 5, moves })).toEqual({ low: false, perMonth: 15, daysLeft: 90, toOrder: 0 });
    expect(forecast({ quantity: 10, min: 5, moves })).toEqual({ low: false, perMonth: 15, daysLeft: 20, toOrder: 25 });
  });

  it('liste de commande Excel', async () => {
    await receive('gloves', 2, '9', 5);
    await receive('helmet', 50);
    const res = await http().get('/ppe/order.xlsx').set(as('sup')).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (d: Buffer) => parts.push(d)).on('end', () => cb(null, Buffer.concat(parts)));
    }).expect(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    const ws = wb.worksheets[0];
    expect(ws.rowCount).toBe(2);
    expect((ws.getRow(2).values as any[]).slice(1, 3)).toEqual(['Gants', '9']);
    expect(ws.getRow(2).getCell(8).value).toBe(8);
  });

  it('données de démonstration', async () => {
    const users = app.get(UsersService);
    for (const [fullName, email, role] of DEMO_USERS) await users.create({ fullName, email, password: PASSWORD, role, siteIds: role === Role.Inspector || role === Role.Supervisor ? [site] : [] });
    expect(await seedDemoPpe(users, service)).toBe(13);
    const o = await get('hse', '/overview');
    expect(o.units.map((u: any) => u.state).sort()).toEqual(['due', 'ok', 'ok', 'ok', 'overdue']);
    expect(o.issues.filter((i: any) => i.status === 'requested')).toHaveLength(1);
    await expect(seedDemoPpe(users, service)).rejects.toThrow('déjà un stock');
  });
});
