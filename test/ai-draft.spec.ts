import { INestApplication } from '@nestjs/common';
import { rmSync } from 'fs';
import request from 'supertest';
import { Role } from '../src/common/role.enum';
import { AiDraftService } from '../src/incidents/ai/ai-draft.service';
import { MediaService } from '../src/incidents/media/media.service';
import { UsersService } from '../src/users/users.service';
import { createTestApp, FakeAi, FakeTranscriber } from './test-app';

const PASSWORD = 'Secret@123';
const AUDIO = Buffer.alloc(4000, 7);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);

describe('AI draft', () => {
  let app: INestApplication;
  let ai: FakeAi;
  let transcriber: FakeTranscriber;
  let storageDir: string;
  let tokens: Record<string, string>;
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const settle = async () => {
    await Promise.all([...app.get(MediaService).running]);
    await Promise.all([...app.get(AiDraftService).running]);
  };

  beforeEach(async () => {
    let t;
    ({ app, ai, storageDir, transcriber, ...t } = await createTestApp());
    const users = app.get(UsersService);
    tokens = {};
    for (const [n, r] of [['inspector', Role.Inspector], ['other', Role.Inspector], ['supervisor', Role.Supervisor]] as [string, Role][]) {
      await users.create({ fullName: `${n} t`, email: `${n}@t.tn`, password: PASSWORD, role: r });
      tokens[n] = (await http().post('/auth/login').send({ email: `${n}@t.tn`, password: PASSWORD })).body.accessToken;
    }
  });

  afterEach(async () => {
    await settle();
    await app.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  const incidentWithMedia = async () => {
    const id = (await http().post('/incidents').set(as('inspector')).send({ title: 'Signalement terrain', place: 'Derrick 2' })).body.id;
    await http().post(`/incidents/${id}/media`).set(as('inspector')).attach('file', JPEG, { filename: 'p.jpg', contentType: 'image/jpeg' }).expect(201);
    await http().post(`/incidents/${id}/media`).set(as('inspector')).attach('file', Buffer.alloc(800, 3), { filename: 'n.m4a', contentType: 'audio/mp4' }).expect(201);
    await settle(); // transcription terminée
    return id as string;
  };
  const draft = async (id: string) => {
    await http().post(`/incidents/${id}/ai-draft`).set(as('inspector')).expect(202);
    await settle();
    return (await http().get(`/incidents/${id}`).set(as('inspector'))).body;
  };

  it('detects, writes a proposal from the transcript, and suggests severity from the risk matrix', async () => {
    const id = await incidentWithMedia();
    const i = await draft(id);
    expect(i.aiDraft).toMatchObject({
      status: 'done', detectionRan: true, model: 'qwen2.5:3b', accepted: false,
      proposal: { type: 'ppe', probability: 3, consequence: 4 },
      riskScore: 12, suggestedSeverity: 'high',
    });
    expect(i.aiDraft.detections).toEqual([expect.objectContaining({ label: 'no_helmet', mediaId: i.media[0].id })]);
    expect(ai.reportCalls[0]).toMatchObject({ transcript: 'Fuite d’huile sur la pompe, zone B.', place: 'Derrick 2',
      detections: [{ label: 'no_helmet', confidence: 0.82 }] });
    // Rien n'est copié dans l'incident tant que l'inspecteur n'a pas validé.
    expect(i.title).toBe('Signalement terrain');
    expect(i.severity).toBe('medium');
  });

  it('recognises the site named in the note and lists the fields left to the inspector', async () => {
    transcriber.text = 'Fumée noire sur la conduite de gaz au champ d’El Borma.';
    ai.proposal = { ...ai.proposal, type: 'other', place: '', missing: ['description', 'bogus'] } as any;
    const id = await incidentWithMedia();
    const i = await draft(id);
    expect(i.aiDraft.suggestedSiteName).toBe('Champ d’El Borma');
    expect(i.aiDraft.suggestedSiteId).toEqual(expect.any(String));
    // le lieu « Derrick 2 » a été saisi : seul le type reste à préciser (+ description demandée par le LLM)
    expect(i.aiDraft.missingFields.sort()).toEqual(['description', 'type']);
    expect(i.aiDraft.missingFields).not.toContain('bogus');
  });

  it('asks for the site when the note names none, and keeps a place the AI found', async () => {
    ai.proposal = { ...ai.proposal, place: 'pompe P-102, zone B', missing: [] } as any;
    const id = await incidentWithMedia();
    const i = await draft(id);
    expect(i.aiDraft.suggestedSiteId).toBeNull();
    expect(i.aiDraft.missingFields).toEqual(['site']);
    expect(i.aiDraft.proposal.place).toBe('pompe P-102, zone B');
  });

  it('says the AI service is down when neither the note nor the photo could be analysed', async () => {
    ai.detectorReady = false;
    transcriber.fail = true;
    const id = (await http().post('/incidents').set(as('inspector')).send({})).body.id;
    await http().post(`/incidents/${id}/media`).set(as('inspector')).attach('file', JPEG, { filename: 'p.jpg', contentType: 'image/jpeg' }).expect(201);
    await http().post(`/incidents/${id}/media`).set(as('inspector')).attach('file', AUDIO, { filename: 'n.m4a', contentType: 'audio/mp4' }).expect(201);
    await settle();
    const i = await draft(id);
    expect(i.aiDraft.status).toBe('unavailable');
    expect(i.aiDraft.error).toMatch(/service IA ne répond pas/);
  });

  it('does not invent a report from a photo with nothing detected and no voice note', async () => {
    ai.detectorReady = false;
    const id = (await http().post('/incidents').set(as('inspector')).send({})).body.id;
    await http().post(`/incidents/${id}/media`).set(as('inspector')).attach('file', JPEG, { filename: 'p.jpg', contentType: 'image/jpeg' }).expect(201);
    const i = await draft(id);
    expect(i.aiDraft.status).toBe('unavailable');
    expect(i.aiDraft.error).toMatch(/note vocale/);
    expect(ai.reportCalls).toHaveLength(0);
  });

  it('works on an untitled draft and records what it analysed', async () => {
    const id = (await http().post('/incidents').set(as('inspector')).send({})).body.id;
    await http().post(`/incidents/${id}/media`).set(as('inspector')).attach('file', JPEG, { filename: 'p.jpg', contentType: 'image/jpeg' }).expect(201);
    const i = await draft(id);
    expect(i.aiDraft.status).toBe('done');
    expect(i.aiDraft.analyzedMedia).toEqual([i.media[0].id]);
    expect(ai.reportCalls[0].title).toBeUndefined();
    expect(ai.reportCalls[0].type_hint).toBeUndefined();
  });

  it('runs again when a photo is added while the analysis is running', async () => {
    const id = await incidentWithMedia();
    await http().post(`/incidents/${id}/ai-draft`).set(as('inspector')).expect(202);
    await http().post(`/incidents/${id}/media`).set(as('inspector')).attach('file', JPEG, { filename: 'p2.jpg', contentType: 'image/jpeg' }).expect(201);
    await http().post(`/incidents/${id}/ai-draft`).set(as('inspector')).expect(202); // pendant la génération
    for (let k = 0; k < 5; k++) await settle();
    const i = (await http().get(`/incidents/${id}`).set(as('inspector'))).body;
    expect(ai.reportCalls).toHaveLength(2);
    expect(i.aiDraft.status).toBe('done');
    expect(i.aiDraft.analyzedMedia).toHaveLength(3);
  });

  it('records which proposed fields the inspector kept', async () => {
    const id = await incidentWithMedia();
    await draft(id);
    const r = await http().post(`/incidents/${id}/ai-draft/accept`).set(as('inspector'))
      .send({ title: 'Ouvrier sans casque près du derrick', type: 'ppe', fields: ['title', 'type'] }).expect(200);
    expect(r.body.aiDraft).toMatchObject({ accepted: true, acceptedFields: ['title', 'type'] });
    await http().post(`/incidents/${id}/ai-draft/accept`).set(as('inspector')).send({ fields: ['bogus'] }).expect(400);
  });

  it('still drafts without detection when the model is not trained yet', async () => {
    ai.detectorReady = false;
    const i = await draft(await incidentWithMedia());
    expect(i.aiDraft).toMatchObject({ status: 'done', detectionRan: false, detections: [] });
    expect(ai.reportCalls[0].detections).toEqual([]);
  });

  it('marks the draft unavailable when the LLM is down, and lets the user retry', async () => {
    ai.llmReady = false;
    const id = await incidentWithMedia();
    let i = await draft(id);
    expect(i.aiDraft).toMatchObject({ status: 'unavailable', error: expect.stringContaining('Ollama') });
    ai.llmReady = true;
    i = await draft(id);
    expect(i.aiDraft.status).toBe('done');
  });

  it('is unavailable at once when no AI service is configured', async () => {
    ai.enabled = false;
    const id = await incidentWithMedia();
    const r = await http().post(`/incidents/${id}/ai-draft`).set(as('inspector')).expect(202);
    expect(r.body.aiDraft.status).toBe('unavailable');
    expect(ai.reportCalls).toHaveLength(0);
  });

  it('copies only the fields the inspector accepts, and records who accepted', async () => {
    const id = await incidentWithMedia();
    const i = await draft(id);
    const r = await http().post(`/incidents/${id}/ai-draft/accept`).set(as('inspector'))
      .send({ title: i.aiDraft.proposal.title, description: 'Corrigé par l’inspecteur', type: 'ppe', severity: 'high' }).expect(200);
    expect(r.body).toMatchObject({ title: 'Ouvrier sans casque près du derrick', description: 'Corrigé par l’inspecteur', type: 'ppe', severity: 'high' });
    expect(r.body.aiDraft.accepted).toBe(true);
  });

  it('protects the draft: reporter only, before sending, and only once ready', async () => {
    const id = await incidentWithMedia();
    await http().post(`/incidents/${id}/ai-draft/accept`).set(as('inspector')).send({ title: 'Trop tôt' }).expect(400);
    await http().post(`/incidents/${id}/ai-draft`).set(as('other')).expect(404);
    await http().post(`/incidents/${id}/ai-draft`).set(as('supervisor')).expect(403);
    await http().post(`/incidents/${id}/transitions`).set(as('inspector')).send({ to: 'submitted' }).expect(200);
    await http().post(`/incidents/${id}/ai-draft`).set(as('inspector')).expect(403);
    await http().post(`/incidents/${id}/ai-draft/accept`).set(as('inspector')).send({ severity: 'apocalyptic' }).expect(400);
  });
});
