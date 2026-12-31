import { correctSiteName, siteShortName, SitesService } from '../../sites/sites.service';
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AiClientService, AiUnavailableError } from '../../ai/ai-client.service';
import { AuthUser } from '../../common/decorators';
import { StorageService } from '../../storage/storage.service';
import { IncidentType } from '../incident.enums';
import { AiDraft, Incident, IncidentDocument } from '../incident.schema';
import { IncidentResponse, IncidentsService } from '../incidents.service';
import { MediaKind, TranscriptStatus } from '../media/media.types';
import { LiveHub } from '../../live/live.hub';
import { AcceptAiDraftDto } from './ai-draft.dto';
import { AutoEvacuationService } from './auto-evacuation.service';
import { suggestSeverity } from './risk-matrix';

const TYPES = Object.values(IncidentType) as string[];

@Injectable()
export class AiDraftService {
  private readonly log = new Logger(AiDraftService.name);
  /** Pourquoi l'IA n'a rien à analyser : message clair pour l'inspecteur. */
  private emptyReason(doc: any, detectionRan: boolean): string {
    const audios = (doc.media ?? []).filter((m: any) => m.kind === MediaKind.Audio);
    const photos = (doc.media ?? []).filter((m: any) => m.kind === MediaKind.Photo);
    const notTranscribed = audios.some((m: any) => [TranscriptStatus.Failed, TranscriptStatus.Unavailable].includes(m.transcript?.status));
    if (notTranscribed && photos.length && !detectionRan) {
      return 'Le service IA ne répond pas : ni la note ni les photos n’ont pu être analysées. Vérifiez qu’il est démarré, puis « Réessayer ».';
    }
    if (notTranscribed) return 'La note vocale n’a pas pu être transcrite (service IA indisponible ?). Appuyez sur « Réessayer ».';
    if (audios.length) return 'La note vocale est vide ou inaudible : réenregistrez-la plus près du micro.';
    if (detectionRan) return 'Rien de particulier repéré sur les photos : ajoutez une note vocale pour que l’IA rédige le rapport.';
    return 'Analyse des photos indisponible pour le moment : ajoutez une note vocale pour que l’IA rédige le rapport.';
  }

  /** Générations en cours (tests, arrêt propre). */
  readonly running = new Set<Promise<void>>();
  /** Demandes arrivées pendant une génération (nouvelle photo ou note) : relancer à la fin. */
  private readonly rerun = new Set<string>();

  constructor(
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    private readonly incidentsService: IncidentsService,
    private readonly storage: StorageService,
    private readonly ai: AiClientService,
    private readonly sites: SitesService,
    private readonly evacuation: AutoEvacuationService,
    private readonly live: LiveHub,
  ) {}

  /** Lance la génération en arrière-plan ; le client relit l'incident pour suivre aiDraft.status. */
  async start(user: AuthUser, id: string): Promise<IncidentResponse> {
    const doc = await this.incidentsService.findVisible(user, id);
    if (!this.incidentsService.canEdit(doc, user)) {
      throw new ForbiddenException('Seul le déclarant peut demander un brouillon IA, avant l\'envoi');
    }
    const status = doc.aiDraft?.status;
    if (status === 'pending') {
      this.rerun.add(id);
    } else {
      const pending = (doc.media ?? []).some((m) => m.transcript?.status === TranscriptStatus.Pending);
      if (pending) throw new BadRequestException('La transcription de la note vocale est encore en cours : réessayez dans quelques secondes');
      await this.save(id, (d) => {
        d.aiDraft = this.ai.enabled
          ? ({ ...this.empty(), status: 'pending' } as AiDraft)
          : ({ ...this.empty(), status: 'unavailable', error: "Service IA non configuré (AI_SERVICE_URL)" } as AiDraft);
      });
      if (this.ai.enabled) this.run(id);
    }
    return this.incidentsService.get(user, id);
  }

  /** L'inspecteur valide (et peut corriger) les champs proposés : seuls ceux-ci sont copiés. */
  async accept(user: AuthUser, id: string, dto: AcceptAiDraftDto): Promise<IncidentResponse> {
    const doc = await this.incidentsService.findVisible(user, id);
    if (!this.incidentsService.canEdit(doc, user)) throw new ForbiddenException('Seul le déclarant peut valider le brouillon');
    if (doc.aiDraft?.status !== 'done') throw new BadRequestException("Aucun brouillon IA prêt pour cet incident");
    await this.save(id, (d) => {
      if (dto.title) d.title = dto.title.trim();
      if (dto.description !== undefined) d.description = dto.description.trim();
      if (dto.type) d.type = dto.type;
      if (dto.severity) d.severity = dto.severity;
      d.aiDraft.acceptedAt = new Date();
      d.aiDraft.acceptedBy = new Types.ObjectId(user.id);
      d.aiDraft.acceptedFields = dto.fields ?? (['title', 'description', 'type', 'severity'] as const).filter((f) => dto[f] !== undefined);
    });
    return this.incidentsService.get(user, id);
  }

  // ---------- interne ----------

  private empty(): Partial<AiDraft> {
    return {
      status: 'none', error: null, detections: [], detectionRan: false, proposal: null, suggestedSeverity: null,
      missingFields: [], suggestedSiteId: null, suggestedZoneId: null,
      riskScore: null, riskReason: null, model: null, generatedAt: null, acceptedAt: null, acceptedBy: null, acceptedFields: [], analyzedMedia: [],
    };
  }

  private run(id: string) {
    const job = this.generate(id).then(() => this.told(id), async (e) => {
      const unavailable = e instanceof AiUnavailableError;
      this.log.warn(`Brouillon IA ${unavailable ? 'indisponible' : 'échoué'} (${id}) : ${e.message}`);
      await this.save(id, (d) => {
        d.aiDraft.status = unavailable ? 'unavailable' : 'failed';
        d.aiDraft.error = String(e.message).slice(0, 300);
      }).catch(() => undefined);
      await this.told(id);
    });
    this.running.add(job);
    job.finally(() => {
      this.running.delete(job);
      if (this.rerun.delete(id)) this.restart(id);
    });
  }

  /** Le téléphone du déclarant n'attend pas sa prochaine question pour montrer l'analyse. */
  private async told(id: string) {
    const doc = await this.incidents.findById(id).exec().catch(() => null);
    if (doc) this.live.changed('incidents', [String(doc.reporterId)]);
  }

  /** Nouvelle génération après l'ajout d'un média pendant la précédente. */
  private restart(id: string) {
    const job = this.save(id, (d) => {
      if (d.aiDraft) d.aiDraft.status = 'pending';
    }).then(() => this.run(id), () => undefined);
    this.running.add(job);
    job.finally(() => this.running.delete(job));
  }

  private async generate(id: string): Promise<void> {
    const doc = await this.incidents.findById(id).exec();
    if (!doc) return;

    // 1. Détection sur chaque photo (si le modèle est entraîné).
    const detections: AiDraft['detections'] = [];
    let detectionRan = false;
    for (const m of (doc.media ?? []).filter((x) => x.kind === MediaKind.Photo)) {
      try {
        const buf = await this.storage.readBuffer(m.objectKey);
        const r = await this.ai.detect(buf, m.objectKey.split('/').pop()!, m.mimeType);
        detectionRan = true;
        for (const d of r.detections) detections.push({ mediaId: m._id, label: d.label, confidence: d.confidence, box: d.box });
      } catch (e) {
        if (e instanceof AiUnavailableError) break; // pas de modèle : on continue sans détection
        throw e;
      }
    }

    // 2. Rapport par le LLM à partir de la transcription et des détections.
    const transcript = (doc.media ?? [])
      .filter((m) => m.kind === MediaKind.Audio && m.transcript?.status === TranscriptStatus.Done)
      .map((m) => m.transcript.text)
      .join(' ')
      .trim();
    if (!transcript && detections.length === 0) {
      // Rien à donner au LLM : pas de proposition inventée.
      await this.save(id, (d) => {
        d.aiDraft = {
          ...this.empty(),
          status: 'unavailable',
          detectionRan,
          error: this.emptyReason(doc, detectionRan),
          analyzedMedia: (doc.media ?? []).map((m) => m._id),
        } as AiDraft;
      });
      return;
    }
    const { proposal, model } = await this.ai.report({
      transcript,
      detections: detections.map((d) => ({ label: d.label, confidence: d.confidence })),
      title: doc.title || undefined,
      place: doc.place || undefined,
      type_hint: doc.type !== IncidentType.Other ? doc.type : undefined,
      language: 'fr',
    });
    if (!TYPES.includes(proposal.type)) proposal.type = IncidentType.Other;

    // 3. Gravité proposée par la matrice de risque (déterministe, vérifiable).
    const risk = suggestSeverity(proposal.probability, proposal.consequence, detections.map((d) => d.label));

    // 4. Site cité dans la note ou le lieu, et champs à compléter à la main.
    const site = await this.sites.matchText(`${transcript} ${proposal.place ?? ''} ${doc.place ?? ''}`).catch(() => null);
    // Nom du site corrigé partout (« el borna » → « El Borma ») ; lieu : celui de la note, sinon le site.
    if (site) {
      const fix = (t: string) => correctSiteName(t, site.name);
      for (const k of ['title', 'description', 'place', 'risk_justification'] as const) {
        if (typeof proposal[k] === 'string') proposal[k] = fix(proposal[k]!);
      }
      for (const k of ['hazards', 'actions', 'questions'] as const) {
        if (Array.isArray(proposal[k])) proposal[k] = proposal[k]!.map(fix);
      }
      if (!(proposal.place ?? '').trim()) proposal.place = siteShortName(site.name);
    }
    const where = doc.siteId ? String(doc.siteId) : site?.id;
    const zone = where ? await this.sites.matchZone(where, `${transcript} ${proposal.place ?? ''} ${doc.place ?? ''}`).catch(() => null) : null;
    const missing = new Set<string>((proposal.missing ?? []).filter((f: string) => ['type', 'place', 'severity', 'description'].includes(f)));
    // La gravité vient toujours de la matrice de risque dès qu'il y a une observation.
    if (transcript.trim() || detections.length) missing.delete('severity');
    if (!(proposal.place ?? '').trim() && !doc.place) missing.add('place');
    else missing.delete('place');
    if (proposal.type === IncidentType.Other) missing.add('type');
    else missing.delete('type');
    if (!(proposal.description ?? '').trim()) missing.add('description');
    if (!doc.siteId && !site) missing.add('site');

    await this.save(id, (d) => {
      d.aiDraft = {
        ...this.empty(),
        // « done » vient après la décision d'évacuer : le téléphone qui lit l'analyse voit aussi le compte à rebours.
        status: 'pending',
        detections,
        detectionRan,
        proposal,
        suggestedSeverity: risk.severity,
        riskScore: risk.score,
        riskReason: risk.reason,
        missingFields: [...missing],
        suggestedSiteId: site ? new Types.ObjectId(site.id) : null,
        suggestedZoneId: zone ? new Types.ObjectId(zone.id) : null,
        model,
        generatedAt: new Date(),
        analyzedMedia: (doc.media ?? []).map((m) => m._id),
      } as AiDraft;
    });
    await this.evacuation.consider(id).catch((e) => this.log.error(`Évacuation automatique (${id}) : ${(e as Error).message}`));
    await this.save(id, (d) => {
      d.aiDraft.status = 'done';
    });
  }

  private async save(id: string, change: (d: IncidentDocument) => void, attempts = 3): Promise<void> {
    for (let i = 1; ; i++) {
      const fresh = await this.incidents.findById(id).exec();
      if (!fresh) throw new NotFoundException('Incident introuvable');
      if (!fresh.aiDraft) (fresh as any).aiDraft = this.empty();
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
