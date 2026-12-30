import { INestApplication } from '@nestjs/common';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { cleanPhoto } from '../src/users/photo';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const file = (name: string) => readFileSync(join(__dirname, 'files', name));
/** Photo de téléphone : position GPS, modèle, commentaire, et une vidéo ajoutée à la fin. */
const phone = file('portrait-gps.jpg');
const png = file('portrait-texte.png');

describe('photo de profil', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let hash: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => { hash = await UsersService.hash('Secret@123'); });
  beforeEach(async () => { t = await createTestApp(); app = t.app; });
  afterEach(() => app.close());

  const signIn = async (name: string, role = Role.Inspector) => {
    const u = await t.models.users.create({ fullName: name, email: `${name}@test.tn`, role, passwordHash: hash } as any);
    const { accessToken } = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: 'Secret@123' }).expect(200)).body;
    return { id: String(u._id), auth: { Authorization: `Bearer ${accessToken}` } };
  };
  const send = (auth: Record<string, string>, data: Buffer, name = 'moi.jpg') => http().post('/auth/me/photo').set(auth).attach('file', data, name);
  const kept = (id: string) => { const d = join(t.storageDir, 'profiles', id); return existsSync(d) ? readdirSync(d) : []; };

  it('retire la position GPS, le modèle, les commentaires et la vidéo, sans toucher à l’image', () => {
    expect(['Apple', 'chez moi', 'MotionPhoto'].every((s) => phone.includes(s))).toBe(true);
    const clean = cleanPhoto(phone)!;
    expect(clean).toMatchObject({ ext: 'jpg', width: 320, height: 240 });
    for (const s of ['Exif', 'Apple', 'iPhone', 'chez moi', 'MotionPhoto']) expect(clean.data.includes(s)).toBe(false);
    expect(clean.data.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
    expect(cleanPhoto(clean.data)!.data).toEqual(clean.data); // déjà propre : rien ne change
    const p = cleanPhoto(png)!;
    expect(p).toMatchObject({ ext: 'png', width: 320, height: 240 });
    expect(p.data.includes('33.88')).toBe(false);
  });

  it('refuse un fichier coupé ou déguisé, à n’importe quel endroit', () => {
    for (const f of [phone.subarray(0, 4000), png]) for (let n = 0; n < f.length - 1; n += 37) expect(cleanPhoto(f.subarray(0, n))).toBeNull();
    expect(cleanPhoto(Buffer.from('<svg onload="alert(1)">'))).toBeNull();
    expect(cleanPhoto(Buffer.concat([phone.subarray(0, 3), Buffer.from('<script>')]))).toBeNull();
  });

  it('se choisit, se change et se retire ; un seul fichier reste', async () => {
    const sami = await signIn('sami');
    expect((await http().get('/auth/me').set(sami.auth).expect(200)).body.photo).toBeNull();
    const first = (await send(sami.auth, phone).expect(200)).body;
    expect(first).toMatchObject({ id: sami.id, photo: expect.stringMatching(new RegExp(`^/users/${sami.id}/photo\\?v=[0-9a-f]{8}$`)) });
    expect(first).not.toHaveProperty('photoKey');
    const second = (await send(sami.auth, png, 'moi.png').expect(200)).body;
    expect(second.photo).not.toBe(first.photo);
    expect(kept(sami.id)).toHaveLength(1);
    expect((await http().get('/auth/me').set(sami.auth)).body.photo).toBe(second.photo);
    expect((await http().delete('/auth/me/photo').set(sami.auth).expect(200)).body.photo).toBeNull();
    expect(kept(sami.id)).toHaveLength(0);
    await http().get(second.photo).set(sami.auth).expect(404);
    await http().delete('/auth/me/photo').set(sami.auth).expect(200); // déjà retirée
  });

  it('se voit par toute personne connectée, et par elles seulement', async () => {
    const sami = await signIn('sami');
    const boss = await signIn('direction', Role.Viewer);
    const { photo } = (await send(sami.auth, phone).expect(200)).body;
    const r = await http().get(photo).set(boss.auth).expect(200);
    expect(r.headers['content-type']).toBe('image/jpeg');
    expect(r.headers['cache-control']).toContain('immutable');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.body).toEqual(cleanPhoto(phone)!.data);
    expect((await http().get(photo.split('?')[0]).set(boss.auth).expect(200)).headers['cache-control']).toContain('no-cache');
    await http().get(photo).expect(401);
    await http().get(`/users/${boss.id}/photo`).set(sami.auth).expect(404);
    await http().get('/users/pas-un-id/photo').set(sami.auth).expect(404);
  });

  it('refuse ce qui n’est pas une photo, sans perdre l’ancienne', async () => {
    const sami = await signIn('sami');
    const { photo } = (await send(sami.auth, phone).expect(200)).body;
    await http().post('/auth/me/photo').set(sami.auth).expect(400);
    await send(sami.auth, Buffer.from('pas une image')).expect(400);
    await send(sami.auth, Buffer.concat([phone, Buffer.alloc(3 * 1024 * 1024)])).expect(413);
    const huge = Buffer.from(png);
    huge.writeUInt32BE(30000, 16); // annonce 30 000 pixels de large
    expect((await send(sami.auth, huge, 'x.png').expect(400)).body.message).toContain('2048');
    await http().post('/auth/me/photo').attach('file', phone, 'moi.jpg').expect(401);
    await http().get(photo).set(sami.auth).expect(200);
    expect(kept(sami.id)).toHaveLength(1);
  });

  it('l’administrateur peut la retirer ; les autres non ; tout est tracé', async () => {
    const [sami, sup, admin] = [await signIn('sami'), await signIn('sup', Role.Supervisor), await signIn('admin', Role.Admin)];
    const { photo } = (await send(sami.auth, phone).expect(200)).body;
    expect((await http().get('/users').set(admin.auth).expect(200)).body.find((u: any) => u.id === sami.id).photo).toBe(photo);
    await http().delete(`/users/${sami.id}/photo`).set(sup.auth).expect(403);
    expect((await http().delete(`/users/${sami.id}/photo`).set(admin.auth).expect(200)).body).toMatchObject({ id: sami.id, photo: null });
    expect(kept(sami.id)).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 20));
    const actions = t.models.audit.docs.map((d: any) => d.action);
    expect(actions).toEqual(expect.arrayContaining(['auth.photo', 'user.photo']));
  });

  it('disparaît avec le compte', async () => {
    const [sami, admin] = [await signIn('sami'), await signIn('admin', Role.Admin)];
    const { photo } = (await send(sami.auth, phone).expect(200)).body;
    await http().delete(`/users/${sami.id}`).set(admin.auth).send({}).expect(204);
    expect(kept(sami.id)).toHaveLength(0);
    await http().get(photo).set(admin.auth).expect(404);
    expect(t.models.users.docs.find((u: any) => String(u._id) === sami.id)).toMatchObject({ fullName: 'sami', photoKey: '' });
  });
});
