import { INestApplication } from '@nestjs/common';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { UsersService } from '../src/users/users.service';
import { createTestApp } from './test-app';

const PASSWORD = 'Secret@2026';
const packs = JSON.parse(readFileSync('voice-packs.json', 'utf8'));

describe('Voice models for the phones', () => {
  let app: INestApplication;
  let dir: string;
  let auth: { Authorization: string };
  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'voice-'));
    process.env.VOICE_DIR = dir;
    ({ app } = await createTestApp());
    await app.get(UsersService).create({ fullName: 'Sami', email: 'sami@test.tn', password: PASSWORD, role: Role.Inspector });
    auth = { Authorization: `Bearer ${(await http().post('/auth/login').send({ email: 'sami@test.tn', password: PASSWORD })).body.accessToken}` };
  });
  afterEach(async () => {
    delete process.env.VOICE_DIR;
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Fichiers creux, de la bonne taille. */
  const install = (id: string, skip?: string) => {
    mkdirSync(join(dir, id), { recursive: true });
    for (const f of packs.find((p: any) => p.id === id).files) {
      writeFileSync(join(dir, id, f.name), 'debut');
      if (f.name !== skip) truncateSync(join(dir, id, f.name), f.size);
    }
  };

  it('offers only the complete models', async () => {
    expect((await http().get('/offline/voice').set(auth).expect(200)).body).toEqual({ packs: [] });
    install('fr-en');
    install('ar', 'model.int8.onnx'); // téléchargement interrompu
    const { body } = await http().get('/offline/voice').set(auth).expect(200);
    expect(body.packs.map((p: any) => p.id)).toEqual(['fr-en']);
    expect(body.packs[0]).toMatchObject({ languages: ['fr', 'en'], size: 132469191 });
    expect(body.packs[0].files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    await http().get('/offline/voice').expect(401);
  });

  it('serves a file, resumes a broken download, and nothing else', async () => {
    install('fr-en');
    const size = packs[0].files[1].size;
    const all = await http().get('/offline/voice/fr-en/tokens.txt').set(auth).expect(200);
    expect(Number(all.headers['content-length'])).toBe(size);
    const rest = await http().get('/offline/voice/fr-en/tokens.txt').set(auth).set('Range', `bytes=${size - 10}-`).expect(206);
    expect(rest.headers['content-range']).toBe(`bytes ${size - 10}-${size - 1}/${size}`);
    writeFileSync(join(dir, 'secret.txt'), 'x');
    for (const path of ['fr-en/..%2Fsecret.txt', '..%2F/secret.txt', 'fr-en/autre.txt', 'ar/tokens.txt', 'zz/tokens.txt']) {
      await http().get(`/offline/voice/${path}`).set(auth).expect(404);
    }
    await http().get('/offline/voice/fr-en/tokens.txt').expect(401);
  });
});
