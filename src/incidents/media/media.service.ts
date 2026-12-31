import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model, Types } from 'mongoose';
import { AuthUser } from '../../common/decorators';
import { StorageService } from '../../storage/storage.service';
import { LiveHub } from '../../live/live.hub';
import { TranscriptionService } from '../../transcription/transcription.service';
import { Incident, IncidentDocument, MediaItem } from '../incident.schema';
import { IncidentsService, MediaResponse, toMediaResponse } from '../incidents.service';
import { looksLikeImage, MEDIA_RULES, sniffImage, MediaKind, normalizeMime, SPOKEN_LANGUAGES, TranscriptStatus } from './media.types';

export interface UploadedFileLike {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

@Injectable()
export class MediaService {
  private readonly log = new Logger(MediaService.name);
  /** Transcriptions en cours (pour les tests et l'arrêt propre). */
  readonly running = new Set<Promise<void>>();

  constructor(
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    private readonly incidentsService: IncidentsService,
    private readonly storage: StorageService,
    private readonly transcription: TranscriptionService,
    private readonly live: LiveHub,
  ) {}

  async upload(user: AuthUser, incidentId: string, file: UploadedFileLike | undefined, language?: string): Promise<MediaResponse> {
    if (!file?.buffer?.length) throw new BadRequestException('Aucun fichier reçu (champ « file »)');
    const spokenLanguage = language ? language.trim().toLowerCase() : null;
    if (spokenLanguage && !(SPOKEN_LANGUAGES as readonly string[]).includes(spokenLanguage)) {
      throw new BadRequestException('Langue non prise en charge : fr, ar ou en');
    }
    const doc = await this.incidentsService.findVisible(user, incidentId);
    if (!this.incidentsService.canEdit(doc, user)) {
      throw new ForbiddenException('Seul le déclarant peut ajouter des fichiers à un brouillon ou un rapport renvoyé');
    }

    let mime = normalizeMime(file.mimetype, file.originalname);
    // Le téléphone annonce parfois « image/jpeg » pour un PNG (ou l'inverse) : on se fie aux octets.
    if (MEDIA_RULES[MediaKind.Photo].mimes.includes(mime)) mime = sniffImage(file.buffer) ?? mime;
    const kind = MEDIA_RULES[MediaKind.Photo].mimes.includes(mime) ? MediaKind.Photo
      : MEDIA_RULES[MediaKind.Audio].mimes.includes(mime) ? MediaKind.Audio : null;
    if (!kind) throw new BadRequestException(`Type de fichier non accepté : ${mime || 'inconnu'} (photos JPEG/PNG/WebP, audio M4A/AAC/MP3/WAV/OGG)`);
    const rule = MEDIA_RULES[kind];
    if (file.size > rule.maxBytes) throw new BadRequestException(`Fichier trop lourd (max ${rule.maxBytes / 1024 / 1024} Mo)`);
    if (kind === MediaKind.Photo && !looksLikeImage(file.buffer, mime)) throw new BadRequestException("Le fichier n'est pas une image valide");
    if ((doc.media ?? []).filter((m) => m.kind === kind).length >= rule.maxCount) {
      throw new BadRequestException(`Maximum ${rule.maxCount} ${kind === MediaKind.Photo ? 'photos' : 'notes vocales'} par incident`);
    }

    const mediaId = new Types.ObjectId();
    const objectKey = `incidents/${doc._id}/${mediaId}-${randomUUID().slice(0, 8)}.${rule.ext[mime]}`;
    await this.storage.put(objectKey, file.buffer);

    const willTranscribe = kind === MediaKind.Audio && this.transcription.enabled;
    const item = {
      _id: mediaId,
      kind,
      objectKey,
      mimeType: mime,
      size: file.size,
      uploadedBy: new Types.ObjectId(user.id),
      createdAt: new Date(),
      spokenLanguage: kind === MediaKind.Audio ? spokenLanguage : null,
      transcript: {
        status: kind === MediaKind.Photo ? TranscriptStatus.None : willTranscribe ? TranscriptStatus.Pending : TranscriptStatus.Unavailable,
        text: '', language: null, error: null,
      },
    } as MediaItem;

    try {
      await this.withRetry(incidentId, (d) => { d.media.push(item); });
    } catch (e) {
      await this.storage.delete(objectKey);
      throw e;
    }
    if (willTranscribe) this.startTranscription(incidentId, mediaId, file.buffer, mime, objectKey, spokenLanguage);
    return toMediaResponse(String(doc._id), item);
  }

  async download(user: AuthUser, incidentId: string, mediaId: string) {
    const doc = await this.incidentsService.findVisible(user, incidentId);
    const item = this.find(doc, mediaId);
    const { stream, size } = await this.storage.read(item.objectKey);
    return { stream, size, mimeType: item.mimeType, filename: item.objectKey.split('/').pop()! };
  }

  async remove(user: AuthUser, incidentId: string, mediaId: string): Promise<void> {
    const doc = await this.incidentsService.findVisible(user, incidentId);
    if (!this.incidentsService.canEdit(doc, user)) throw new ForbiddenException('Seul le déclarant peut supprimer ce fichier');
    const item = this.find(doc, mediaId);
    await this.withRetry(incidentId, (d) => {
      d.media = d.media.filter((m) => String(m._id) !== mediaId) as any;
    });
    await this.storage.delete(item.objectKey);
  }

  /** Relance la transcription d'une note vocale (après un échec ou une fois le service IA démarré). */
  async retranscribe(user: AuthUser, incidentId: string, mediaId: string): Promise<MediaResponse> {
    const doc = await this.incidentsService.findVisible(user, incidentId);
    const item = this.find(doc, mediaId);
    if (item.kind !== MediaKind.Audio) throw new BadRequestException("Seules les notes vocales se transcrivent");
    if (!this.transcription.enabled) throw new BadRequestException("Le service de transcription n'est pas configuré (AI_SERVICE_URL)");
    if (item.transcript?.status === TranscriptStatus.Pending) return toMediaResponse(incidentId, item);
    const buffer = await this.storage.readBuffer(item.objectKey);
    await this.setTranscript(incidentId, item._id, { status: TranscriptStatus.Pending, text: '', language: null, error: null });
    this.startTranscription(incidentId, item._id, buffer, item.mimeType, item.objectKey, item.spokenLanguage ?? null);
    return toMediaResponse(incidentId, { ...item, transcript: { status: TranscriptStatus.Pending, text: '', language: null, error: null } } as MediaItem);
  }

  // ---------- interne ----------

  private find(doc: IncidentDocument, mediaId: string): MediaItem {
    const item = (doc.media ?? []).find((m) => String(m._id) === mediaId);
    if (!item) throw new NotFoundException('Fichier introuvable');
    return item;
  }

  private startTranscription(
    incidentId: string, mediaId: Types.ObjectId, audio: Buffer, mime: string, key: string, language: string | null,
  ) {
    const job = (async () => {
      try {
        const r = await this.transcription.transcribe(audio, key.split('/').pop()!, mime, language);
        await this.setTranscript(incidentId, mediaId, { status: TranscriptStatus.Done, text: r.text, language: r.language, error: null });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.log.warn(`Transcription échouée (${incidentId}/${mediaId}) : ${msg}`);
        await this.setTranscript(incidentId, mediaId, { status: TranscriptStatus.Failed, text: '', language: null, error: msg.slice(0, 300) })
          .catch(() => undefined);
      }
    })();
    this.running.add(job);
    job.finally(() => this.running.delete(job));
  }

  private async setTranscript(incidentId: string, mediaId: Types.ObjectId, t: MediaItem['transcript']) {
    let reporter = '';
    await this.withRetry(incidentId, (d) => {
      reporter = String(d.reporterId);
      const item = d.media.find((m) => String(m._id) === String(mediaId));
      if (item) item.transcript = t;
    });
    this.live.changed('incidents', [reporter]);
  }

  /** Relit l'incident et applique la modification ; réessaie si un autre envoi l'a modifié entre-temps. */
  private async withRetry(incidentId: string, change: (d: IncidentDocument) => void, attempts = 3): Promise<void> {
    for (let i = 1; ; i++) {
      const fresh = await this.incidents.findById(incidentId).exec();
      if (!fresh) throw new NotFoundException('Incident introuvable');
      if (!fresh.media) (fresh as any).media = [];
      change(fresh);
      try {
        await fresh.save();
        return;
      } catch (e) {
        if (i >= attempts || (e as Error).name !== 'VersionError') throw e;
      }
    }
  }
}
