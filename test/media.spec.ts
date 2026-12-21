import { INestApplication } from '@nestjs/common';
import { existsSync, readdirSync, rmSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { MediaService } from '../src/incidents/media/media.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp, FakeTranscriber } from './test-app';

const PASSWORD = 'Secret@123';
// Plus petit JPEG reconnaissable (signature FF D8 FF) + données.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 2)]);
const AUDIO = Buffer.alloc(4000, 7);

describe('Incident media', () => {
  let app: INestApplication;
  let transcriber: FakeTranscriber;
  let storageDir: string;
  let tokens: Record<string, string>;
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const settle = () => Promise.all([...app.get(MediaService).running]);

  beforeEach(async () => {
    ({ app, transcriber, storageDir } = await createTestApp());
    const users = app.get(UsersService);
    tokens = {};
    for (const [name, role] of [['inspector', Role.Inspector], ['inspector2', Role.Inspector], ['supervisor', Role.Supervisor], ['viewer', Role.Viewer]] as [string, Role][]) {
      await users.create({ fullName: `${name} test`, email: `${name}@test.tn`, password: PASSWORD, role });
      tokens[name] = (await http().post('/auth/login').send({ email: `${name}@test.tn`, password: PASSWORD })).body.accessToken;
    }
  });

  afterEach(async () => {
    await settle();
    await app.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  const newIncident = async (who = 'inspector', submit = false) =>
    (await http().post('/incidents').set(as(who)).send({ title: 'Fuite pompe P-1', submit })).body.id as string;
  const upload = (id: string, buf: Buffer, name: string, type: string, who = 'inspector') =>
    http().post(`/incidents/${id}/media`).set(as(who)).attach('file', buf, { filename: name, contentType: type });

  it('uploads a photo, stores it and serves it back to authorised users', async () => {
    const id = await newIncident();
    const r = await upload(id, JPEG, 'photo.jpg', 'image/jpeg').expect(201);
    expect(r.body).toMatchObject({ kind: 'photo', mimeType: 'image/jpeg', size: JPEG.length, transcript: { status: 'none' } });
    expect(r.body.url).toBe(`/incidents/${id}/media/${r.body.id}`);
    expect(readdirSync(join(storageDir, 'incidents', id))).toHaveLength(1);

    const file = await http().get(r.body.url).set(as('supervisor')).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(Buffer.compare(file.body, JPEG)).toBe(0);

    await http().get(r.body.url).set(as('inspector2')).expect(404); // pas son incident
    await http().get(r.body.url).expect(401);

    const detail = await http().get(`/incidents/${id}`).set(as('inspector'));
    expect(detail.body.media).toHaveLength(1);
    expect(detail.body.media[0].objectKey).toBeUndefined(); // chemin interne jamais exposé
  });

  it('passes the spoken language chosen by the inspector to Whisper, and keeps it for a retry', async () => {
    const id = await newIncident();
    const r = await http().post(`/incidents/${id}/media`).set(as('inspector'))
      .field('language', 'ar').attach('file', AUDIO, { filename: 'note.m4a', contentType: 'audio/mp4' }).expect(201);
    expect(r.body.spokenLanguage).toBe('ar');
    await settle();
    await http().post(`/incidents/${id}/media/${r.body.id}/transcribe`).set(as('inspector')).expect(202);
    await settle();
    expect(transcriber.languages).toEqual(['ar', 'ar']);
    await http().post(`/incidents/${id}/media`).set(as('inspector'))
      .field('language', 'de').attach('file', AUDIO, { filename: 'n2.m4a', contentType: 'audio/mp4' }).expect(400);
  });

  it('transcribes a voice note in the background', async () => {
    const id = await newIncident();
    const r = await upload(id, AUDIO, 'note.m4a', 'audio/mp4').expect(201);
    expect(r.body.transcript.status).toBe('pending');
    await settle();
    const detail = await http().get(`/incidents/${id}`).set(as('inspector'));
    expect(detail.body.media[0].transcript).toEqual({ status: 'done', text: transcriber.text, language: 'fr', error: null });
    expect(transcriber.calls).toBe(1);
  });

  it('records a failed transcription and lets the user retry', async () => {
    transcriber.fail = true;
    const id = await newIncident();
    const r = await upload(id, AUDIO, 'note.m4a', 'audio/mp4').expect(201);
    await settle();
    let detail = await http().get(`/incidents/${id}`).set(as('inspector'));
    expect(detail.body.media[0].transcript).toMatchObject({ status: 'failed', error: expect.stringContaining('indisponible') });

    transcriber.fail = false;
    await http().post(`/incidents/${id}/media/${r.body.id}/transcribe`).set(as('inspector')).expect(202);
    await settle();
    detail = await http().get(`/incidents/${id}`).set(as('inspector'));
    expect(detail.body.media[0].transcript.status).toBe('done');
  });

  it('marks transcription unavailable when no AI service is configured', async () => {
    transcriber.enabled = false;
    const id = await newIncident();
    const r = await upload(id, AUDIO, 'note.m4a', 'audio/mp4').expect(201);
    expect(r.body.transcript.status).toBe('unavailable');
    expect(transcriber.calls).toBe(0);
    await http().post(`/incidents/${id}/media/${r.body.id}/transcribe`).set(as('inspector')).expect(400);
  });

  it('accepts octet-stream uploads by file extension (phones often send that)', async () => {
    const id = await newIncident();
    const r = await upload(id, PNG, 'IMG_001.png', 'application/octet-stream').expect(201);
    expect(r.body.mimeType).toBe('image/png');
  });

  it('accepts a PNG sent as JPEG by the image picker, and stores its real type', async () => {
    const id = await newIncident();
    const r = await upload(id, PNG, 'scaled_1000.jpg', 'image/jpeg').expect(201);
    expect(r.body.mimeType).toBe('image/png');
  });

  it('rejects wrong types, fake images, empty uploads and too many photos', async () => {
    const id = await newIncident();
    await upload(id, Buffer.from('%PDF-1.4'), 'doc.pdf', 'application/pdf').expect(400);
    await upload(id, Buffer.from('not really a jpeg'), 'x.jpg', 'image/jpeg').expect(400);
    await http().post(`/incidents/${id}/media`).set(as('inspector')).expect(400);
    for (let i = 0; i < 6; i++) await upload(id, JPEG, `p${i}.jpg`, 'image/jpeg').expect(201);
    const r = await upload(id, JPEG, 'p7.jpg', 'image/jpeg').expect(400);
    expect(r.body.message).toContain('Maximum 6 photos');
  });

  it('only the reporter can add or delete files, and only while draft or returned', async () => {
    const id = await newIncident();
    await upload(id, JPEG, 'a.jpg', 'image/jpeg', 'supervisor').expect(403);
    await upload(id, JPEG, 'a.jpg', 'image/jpeg', 'viewer').expect(403);
    await upload(id, JPEG, 'a.jpg', 'image/jpeg', 'inspector2').expect(404);
    const m = await upload(id, JPEG, 'a.jpg', 'image/jpeg').expect(201);

    await http().post(`/incidents/${id}/transitions`).set(as('inspector')).send({ to: 'submitted' }).expect(200);
    await upload(id, JPEG, 'b.jpg', 'image/jpeg').expect(403);
    await http().delete(`/incidents/${id}/media/${m.body.id}`).set(as('inspector')).expect(403);

    await http().post(`/incidents/${id}/transitions`).set(as('supervisor')).send({ to: 'returned', comment: 'Autre angle' }).expect(200);
    await http().delete(`/incidents/${id}/media/${m.body.id}`).set(as('inspector')).expect(204);
    expect(existsSync(join(storageDir, 'incidents', id)) ? readdirSync(join(storageDir, 'incidents', id)) : []).toHaveLength(0);
    await http().get(`/incidents/${id}/media/${m.body.id}`).set(as('inspector')).expect(404);
  });

  it('handles concurrent uploads without losing any', async () => {
    const id = await newIncident();
    await Promise.all([0, 1, 2].map((i) => upload(id, JPEG, `c${i}.jpg`, 'image/jpeg').expect(201)));
    const detail = await http().get(`/incidents/${id}`).set(as('inspector'));
    expect(detail.body.media).toHaveLength(3);
  });
});
