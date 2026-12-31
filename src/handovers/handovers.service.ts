import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { AiClientService } from '../ai/ai-client.service';
import { AuthUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { UploadedFileLike } from '../incidents/media/media.service';
import { MAX_UPLOAD_BYTES, normalizeMime, SPOKEN_LANGUAGES } from '../incidents/media/media.types';
import { LiveHub } from '../live/live.hub';
import { NotificationKind } from '../notifications/notification.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { SitesService } from '../sites/sites.service';
import { StorageService } from '../storage/storage.service';
import { TranscriptionService } from '../transcription/transcription.service';
import { UsersService } from '../users/users.service';
import { userRef, UserRef } from '../users/users.lookup';
import { Handover, HandoverDocument, HandoverStatus } from './handover.schema';

const AUDIO = ['audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/wav', 'audio/webm', 'audio/ogg'];
const EXT: Record<string, string> = { 'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/webm': 'webm', 'audio/ogg': 'ogg' };

export interface HandoverResponse {
  id: string;
  siteId: string | null;
  siteName: string | null;
  author: UserRef | null;
  createdAt: Date;
  status: HandoverStatus;
  language: string | null;
  transcript: string;
  summary: string;
  inProgress: string[];
  risks: string[];
  toDo: string[];
  error: string;
  audioUrl: string;
  acknowledgedBy: { user: UserRef | null; at: Date }[];
  acknowledged: boolean;
}

/** Passations de poste : l'agent dicte, Whisper transcrit, le LLM résume ; l'équipe suivante confirme la lecture. */
@Injectable()
export class HandoversService {
  private readonly log = new Logger(HandoversService.name);

  constructor(
    @InjectModel(Handover.name) private readonly handovers: Model<Handover>,
    private readonly storage: StorageService,
    private readonly transcription: TranscriptionService,
    private readonly ai: AiClientService,
    private readonly notifications: NotificationsService,
    private readonly sites: SitesService,
    private readonly users: UsersService,
    private readonly live: LiveHub,
  ) {}

  async create(user: AuthUser, file: UploadedFileLike | undefined, siteId?: string, language?: string): Promise<HandoverResponse> {
    if (!file?.buffer?.length) throw new BadRequestException('La note vocale est obligatoire');
    if (file.size > MAX_UPLOAD_BYTES) throw new BadRequestException('Note vocale trop lourde');
    const mime = normalizeMime(file.mimetype, file.originalname);
    if (!AUDIO.includes(mime)) throw new BadRequestException('Format audio non pris en charge');
    if (language && !(SPOKEN_LANGUAGES as readonly string[]).includes(language)) throw new BadRequestException('Langue : fr, ar ou en');
    if (siteId && !(isValidObjectId(siteId) && (await this.sites.exists(siteId)))) throw new BadRequestException('Site inconnu');
    const key = `handovers/${new Date().toISOString().slice(0, 10)}/${randomUUID()}.${EXT[mime] ?? 'm4a'}`;
    await this.storage.put(key, file.buffer);
    const doc = await this.handovers.create({
      siteId: siteId ? new Types.ObjectId(siteId) : null, authorId: new Types.ObjectId(user.id), objectKey: key,
      mimeType: mime, size: file.size, language: language ?? null, status: HandoverStatus.Processing, acknowledgedBy: [],
    });
    // Transcription et résumé en arrière-plan : l'agent n'attend pas.
    void this.process(doc._id, file.buffer, file.originalname ?? `passation.${EXT[mime]}`, user.id);
    return (await this.toResponses([doc], user))[0];
  }

  /** Transcrit puis résume ; prévient les superviseurs et responsables HSE. Exposé pour les tests. */
  async process(id: Types.ObjectId, audio: Buffer, filename: string, authorId: string): Promise<void> {
    const doc = await this.handovers.findById(id).exec();
    if (!doc) return;
    try {
      const t = await this.transcription.transcribe(audio, filename, doc.mimeType, doc.language);
      doc.transcript = t.text;
      if (!t.text.trim()) throw new Error('Note vide ou inaudible');
      const site = this.sites.name(doc.siteId ? String(doc.siteId) : null) ?? '';
      const s = await this.ai.handover({ transcript: t.text, site });
      doc.summary = s.summary;
      doc.inProgress = s.in_progress;
      doc.risks = s.risks;
      doc.toDo = s.to_do;
      doc.status = HandoverStatus.Ready;
      doc.error = '';
    } catch (e) {
      doc.status = HandoverStatus.Failed;
      doc.error = (e as Error).message.slice(0, 300);
      this.log.warn(`Passation ${id} : ${doc.error}`);
    }
    await doc.save();
    this.live.changed('handovers');
    if (doc.status === HandoverStatus.Ready) {
      const site = this.sites.name(doc.siteId ? String(doc.siteId) : null);
      await this.notifications.notifyRoles([Role.Supervisor, Role.HseManager, Role.Inspector], {
        kind: NotificationKind.HandoverPosted,
        title: `Passation de poste${site ? ` · ${site}` : ''}`,
        body: doc.summary.slice(0, 160),
        targetId: doc._id,
      }, authorId);
    }
  }

  async list(user: AuthUser, q: { siteId?: string; limit?: number }): Promise<HandoverResponse[]> {
    const filter: FilterQuery<Handover> = {};
    if (q.siteId && isValidObjectId(q.siteId)) filter.siteId = new Types.ObjectId(q.siteId);
    const docs = await this.handovers.find(filter).sort({ createdAt: -1 }).limit(Math.min(Number(q.limit) || 30, 100)).exec();
    return this.toResponses(docs, user);
  }

  async acknowledge(user: AuthUser, id: string): Promise<HandoverResponse> {
    const doc = await this.find(id);
    if (!doc.acknowledgedBy.some((a) => String(a.userId) === user.id)) {
      doc.acknowledgedBy.push({ userId: new Types.ObjectId(user.id), at: new Date() });
      await doc.save();
    }
    return (await this.toResponses([doc], user))[0];
  }

  async audio(id: string) {
    const doc = await this.find(id);
    return { ...(await this.storage.read(doc.objectKey)), mimeType: doc.mimeType };
  }

  private async find(id: string): Promise<HandoverDocument> {
    const doc = isValidObjectId(id) ? await this.handovers.findById(id).exec() : null;
    if (!doc) throw new NotFoundException('Passation introuvable');
    return doc;
  }

  private async toResponses(docs: HandoverDocument[], user: AuthUser): Promise<HandoverResponse[]> {
    const map = await this.users.lookup(docs.flatMap((d) => [String(d.authorId), ...d.acknowledgedBy.map((a) => String(a.userId))]));
    return docs.map((d) => ({
      id: String(d._id),
      siteId: d.siteId ? String(d.siteId) : null,
      siteName: this.sites.name(d.siteId ? String(d.siteId) : null),
      author: userRef(map, d.authorId),
      createdAt: (d as any).createdAt,
      status: d.status,
      language: d.language,
      transcript: d.transcript ?? '',
      summary: d.summary ?? '',
      inProgress: d.inProgress ?? [],
      risks: d.risks ?? [],
      toDo: d.toDo ?? [],
      error: d.error ?? '',
      audioUrl: `/handovers/${d._id}/audio`,
      acknowledgedBy: d.acknowledgedBy.map((a) => ({ user: userRef(map, a.userId), at: a.at })),
      acknowledged: d.acknowledgedBy.some((a) => String(a.userId) === user.id),
    }));
  }
}
