import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { Counter } from '../common/counter.schema';
import { Role } from '../common/role.enum';
import { NotificationKind } from '../notifications/notification.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { AuthUser } from '../common/decorators';
import { decidesOn } from '../common/site-scope';
import { SitesService } from '../sites/sites.service';
import { IncidentWeatherResponse, WeatherService } from '../weather/weather.service';
import { UsersService } from '../users/users.service';
import { userRef, UserMap, UserRef } from '../users/users.lookup';
import { CreateIncidentDto, ListIncidentsQuery, TransitionDto, UpdateIncidentDto } from './dto/incident.dto';
import {
  EDITABLE_STATUSES, IncidentStatus, IncidentType, SEE_ALL_ROLES, Severity, TRANSITIONS, TransitionRule,
} from './incident.enums';
import { Incident, IncidentDocument, MediaItem } from './incident.schema';
import { MediaKind, TranscriptStatus } from './media/media.types';
import { ActionStatus, CorrectiveAction } from './actions/action.schema';

export interface SiteSummary {
  siteId: string | null;
  siteName: string | null;
  total: number;
  open: number;
  toValidate: number;
  criticalOpen: number;
  maxOpenSeverity: Severity | null;
}

export interface IncidentResponse {
  id: string;
  reference: string;
  title: string;
  description: string;
  type: IncidentType;
  severity: Severity;
  status: IncidentStatus;
  location: { lat: number; lng: number } | null;
  place: string;
  siteId: string | null;
  siteName: string | null;
  zoneId: string | null;
  zoneName: string | null;
  reporter: UserRef | null;
  occurredAt: Date;
  createdAt: Date;
  updatedAt: Date;
  history: { at: Date; by: UserRef | null; from: IncidentStatus | null; to: IncidentStatus; comment?: string }[];
  media: MediaResponse[];
  aiDraft: AiDraftResponse;
  /** Évacuation décidée par l'analyse ; null s'il n'y en a pas. */
  evacuation: {
    status: 'needs_site' | 'counting' | 'started' | 'cancelled' | 'skipped'; kind: string; siteId: string | null; siteName: string | null;
    /** Compté ici : l'heure du téléphone peut être fausse. */
    secondsLeft: number; avoid: { x: number; y: number }[]; emergencyId: string | null;
  } | null;
  /** Météo à cet endroit et à ce moment ; null si elle est inconnue. */
  weather: IncidentWeatherResponse | null;
  /** Statuts vers lesquels l'utilisateur courant peut faire passer l'incident. */
  allowedTransitions: { to: IncidentStatus; commentRequired: boolean }[];
  canEdit: boolean;
  /** Un responsable du site peut préciser la zone d'un rapport envoyé. */
  canSetZone: boolean;
}

export interface MediaResponse {
  id: string;
  kind: MediaKind;
  mimeType: string;
  size: number;
  createdAt: Date;
  /** Chemin à appeler avec le jeton (GET). */
  url: string;
  transcript: { status: TranscriptStatus; text: string; language: string | null; error: string | null };
  /** Langue choisie pour une note vocale (fr, ar, en) ; null = automatique. */
  spokenLanguage: string | null;
}

export interface AiDraftResponse {
  status: 'none' | 'pending' | 'done' | 'failed' | 'unavailable';
  error: string | null;
  detectionRan: boolean;
  detections: { mediaId: string; label: string; confidence: number; box: number[] }[];
  proposal: Record<string, any> | null;
  suggestedSeverity: string | null;
  riskScore: number | null;
  riskReason: string | null;
  model: string | null;
  generatedAt: Date | null;
  accepted: boolean;
  acceptedFields: string[];
  /** Champs que l'IA n'a pas pu remplir : à demander à l'inspecteur. */
  missingFields: string[];
  suggestedSiteId: string | null;
  suggestedSiteName: string | null;
  suggestedZoneId: string | null;
  suggestedZoneName: string | null;
  /** Médias (photos, notes) pris en compte par cette analyse. */
  analyzedMedia: string[];
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

@Injectable()
export class IncidentsService {
  private readonly log = new Logger(IncidentsService.name);

  constructor(
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    @InjectModel(Counter.name) private readonly counters: Model<Counter>,
    private readonly users: UsersService,
    private readonly sites: SitesService,
    private readonly notifications: NotificationsService,
    @InjectModel(CorrectiveAction.name) private readonly actions: Model<CorrectiveAction>,
    private readonly weather: WeatherService,
  ) {}

  // ---------- lecture ----------

  /**
   * Incidents visibles regroupés par site (carte du tableau de bord) :
   * total, ouverts (ni brouillon ni clôturé), à valider, critiques ouverts, gravité ouverte la plus haute.
   */
  async bySite(user: AuthUser): Promise<SiteSummary[]> {
    const filter: FilterQuery<Incident> = { status: { $ne: IncidentStatus.Draft } };
    if (!SEE_ALL_ROLES.includes(user.role)) filter.reporterId = new Types.ObjectId(user.id);
    const docs = (await this.incidents.find(filter).exec()) as any[];
    const rank = [Severity.Low, Severity.Medium, Severity.High, Severity.Critical];
    const out = new Map<string, SiteSummary>();
    for (const d of docs) {
      const key = d.siteId ? String(d.siteId) : 'none';
      const s = out.get(key) ?? { siteId: d.siteId ? key : null, siteName: this.sites.name(d.siteId ? key : null), total: 0, open: 0, toValidate: 0, criticalOpen: 0, maxOpenSeverity: null };
      s.total++;
      const open = d.status !== IncidentStatus.Closed;
      if (open) {
        s.open++;
        if (d.severity === Severity.Critical) s.criticalOpen++;
        if (!s.maxOpenSeverity || rank.indexOf(d.severity) > rank.indexOf(s.maxOpenSeverity)) s.maxOpenSeverity = d.severity;
      }
      if (d.status === IncidentStatus.Submitted) s.toValidate++;
      out.set(key, s);
    }
    return [...out.values()].sort((a, b) => b.open - a.open || b.total - a.total);
  }

  async list(user: AuthUser, q: ListIncidentsQuery): Promise<Page<IncidentResponse>> {
    const filter = this.buildFilter(user, q);
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const [docs, total] = await Promise.all([
      this.incidents.find(filter).sort({ occurredAt: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).exec(),
      this.incidents.countDocuments(filter).exec(),
    ]);
    const map = await this.lookupUsers(docs);
    return { items: docs.map((d) => this.toResponse(d, map, user)), total, page, limit };
  }

  /** Tous les incidents d'un filtre de liste (export Excel), du plus récent au plus ancien. */
  async findAllFor(user: AuthUser, q: ListIncidentsQuery, max = 5000): Promise<IncidentDocument[]> {
    return this.incidents.find(this.buildFilter(user, q)).sort({ occurredAt: -1, createdAt: -1 }).limit(max).exec();
  }

  /** Filtre commun à la liste et à l'export : visibilité selon le rôle + critères. */
  buildFilter(user: AuthUser, q: ListIncidentsQuery): FilterQuery<Incident> {
    const filter: FilterQuery<Incident> = {};
    if (!SEE_ALL_ROLES.includes(user.role) || q.mine) filter.reporterId = new Types.ObjectId(user.id);
    if (q.status) {
      const statuses = q.status.split(',').map((s) => s.trim());
      const bad = statuses.filter((s) => !Object.values(IncidentStatus).includes(s as IncidentStatus));
      if (bad.length) throw new BadRequestException(`Statut inconnu : ${bad.join(', ')}`);
      filter.status = { $in: statuses };
    }
    if (q.severity) filter.severity = q.severity;
    if (q.type) filter.type = q.type;
    if (q.siteId) filter.siteId = new Types.ObjectId(q.siteId);
    else if (q.mySites) filter.siteId = { $in: (user.siteIds ?? []).map((id) => new Types.ObjectId(id)) };
    if (q.zoneId) filter.zoneId = new Types.ObjectId(q.zoneId);
    if (q.from || q.to) {
      filter.occurredAt = {};
      if (q.from) filter.occurredAt.$gte = new Date(q.from);
      if (q.to) filter.occurredAt.$lte = new Date(q.to);
    }
    if (q.q?.trim()) {
      const rx = new RegExp(escapeRegex(q.q.trim()), 'i');
      filter.$or = [{ reference: rx }, { title: rx }, { description: rx }];
    }
    return filter;
  }

  async get(user: AuthUser, id: string): Promise<IncidentResponse> {
    const doc = await this.findVisible(user, id);
    return this.toResponse(doc, await this.lookupUsers([doc]), user);
  }

  // ---------- écriture ----------

  /** Retourne `created: false` si ce clientUuid a déjà été synchronisé (renvoi hors ligne). */
  async create(user: AuthUser, dto: CreateIncidentDto): Promise<{ incident: IncidentResponse; created: boolean }> {
    const reporterId = new Types.ObjectId(user.id);
    if (dto.clientUuid) {
      const existing = await this.incidents.findOne({ reporterId, clientUuid: dto.clientUuid }).exec();
      if (existing) return { incident: this.toResponse(existing, await this.lookupUsers([existing]), user), created: false };
    }

    const now = new Date();
    const occurredAt = dto.occurredAt ? new Date(dto.occurredAt) : now;
    if (occurredAt.getTime() > now.getTime() + 5 * 60_000) {
      throw new BadRequestException("La date de l'incident ne peut pas être dans le futur");
    }
    const history = [{ at: now, by: reporterId, from: null, to: IncidentStatus.Draft }];
    if (dto.submit) this.assertComplete(dto.title);
    if (dto.siteId) await this.assertSite(dto.siteId, occurredAt);
    const zoneId = await this.zoneOn(dto.siteId, dto.zoneId);
    if (dto.submit) history.push({ at: now, by: reporterId, from: IncidentStatus.Draft as any, to: IncidentStatus.Submitted });

    const doc = await this.incidents.create({
      reference: await this.nextReference(occurredAt.getFullYear()),
      title: (dto.title ?? '').trim(),
      description: dto.description?.trim() ?? '',
      type: dto.type ?? IncidentType.Other,
      severity: dto.severity ?? Severity.Medium,
      status: dto.submit ? IncidentStatus.Submitted : IncidentStatus.Draft,
      location: dto.location ? { type: 'Point', coordinates: [dto.location.lng, dto.location.lat] } : null,
      place: dto.place?.trim() ?? '',
      siteId: dto.siteId ? new Types.ObjectId(dto.siteId) : null,
      zoneId,
      reporterId,
      occurredAt,
      clientUuid: dto.clientUuid ?? null,
      history,
    });
    if (dto.submit) await this.notifyTransition(doc, IncidentStatus.Draft, IncidentStatus.Submitted, user.id);
    void this.keepWeather(doc); // le téléphone n'attend pas la météo
    return { incident: this.toResponse(doc, await this.lookupUsers([doc]), user), created: true };
  }

  async update(user: AuthUser, id: string, dto: UpdateIncidentDto): Promise<IncidentResponse> {
    const doc = await this.findVisible(user, id);
    if (!this.canEdit(doc, user)) {
      throw new ForbiddenException('Seul le déclarant peut modifier un brouillon ou un rapport renvoyé');
    }
    const { location, siteId, zoneId, occurredAt, ...rest } = dto;
    if (siteId && siteId !== String(doc.siteId)) await this.assertSite(siteId, occurredAt ? new Date(occurredAt) : doc.occurredAt);
    const otherSite = !!siteId && siteId !== String(doc.siteId);
    const zone = zoneId !== undefined || otherSite ? await this.zoneOn(siteId ?? (doc.siteId ? String(doc.siteId) : undefined), zoneId) : doc.zoneId;
    // Seuls les champs envoyés changent (une clé « undefined » effacerait la valeur).
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) (doc as any)[k] = v;
    if (location) doc.location = { type: 'Point', coordinates: [location.lng, location.lat] };
    if (siteId) doc.siteId = new Types.ObjectId(siteId);
    doc.zoneId = zone ?? null; // celle d'un autre site n'aurait plus de sens
    if (occurredAt) doc.occurredAt = new Date(occurredAt);
    doc.embeddingStale = true; // l'assistant recalculera son vecteur
    const moved = !!(location || siteId || occurredAt);
    if (moved) Object.assign(doc, { weather: null, weatherTries: 0 });
    await doc.save();
    if (moved) void this.keepWeather(doc);
    return this.toResponse(doc, await this.lookupUsers([doc]), user);
  }

  /** Classement, pas contenu : un responsable du site précise la zone, même longtemps après l'envoi. */
  async setZone(user: AuthUser, id: string, zoneId: string | null): Promise<IncidentResponse> {
    const doc = await this.findVisible(user, id);
    if (!this.canSetZone(doc, user)) throw new ForbiddenException('La zone est précisée par un responsable du site');
    doc.zoneId = await this.zoneOn(String(doc.siteId), zoneId);
    doc.embeddingStale = true;
    await doc.save();
    return this.toResponse(doc, await this.lookupUsers([doc]), user);
  }

  private canSetZone(doc: IncidentDocument, user: AuthUser): boolean {
    return !!doc.siteId && doc.status !== IncidentStatus.Draft && (user.role === Role.Admin || decidesOn(user, doc.siteId));
  }

  async transition(user: AuthUser, id: string, dto: TransitionDto): Promise<IncidentResponse> {
    const doc = await this.findVisible(user, id);
    const rule = TRANSITIONS.find((r) => r.from === doc.status && r.to === dto.to);
    if (!rule) throw new BadRequestException(`Passage impossible de « ${doc.status} » à « ${dto.to} »`);
    if (!this.allowed(rule, doc, user)) throw new ForbiddenException('Votre rôle ne permet pas cette action');
    const comment = dto.comment?.trim();
    if (rule.commentRequired && !comment) throw new BadRequestException('Un commentaire est obligatoire pour cette action');
    if (dto.to === IncidentStatus.Submitted) this.assertComplete(doc.title);
    await this.assertActionsAllow(doc, dto.to);

    await this.systemTransition(doc, dto.to, user.id, comment);
    return this.toResponse(doc, await this.lookupUsers([doc]), user);
  }

  /** Change le statut, l'inscrit à l'historique et prévient les personnes concernées. */
  async systemTransition(doc: IncidentDocument, to: IncidentStatus, byUserId: string, comment?: string): Promise<void> {
    const from = doc.status;
    doc.history.push({ at: new Date(), by: new Types.ObjectId(byUserId), from, to, comment });
    doc.status = to;
    await doc.save();
    await this.notifyTransition(doc, from, to, byUserId, comment);
  }

  /** On ne vérifie pas un incident dont des actions restent à faire, ni ne le clôture avant qu'elles soient vérifiées. */
  private async assertActionsAllow(doc: IncidentDocument, to: IncidentStatus) {
    if (to === IncidentStatus.Verification) {
      const open = await this.actions.countDocuments({ incidentId: doc._id, status: ActionStatus.Open }).exec();
      if (open) throw new BadRequestException(`${open} action(s) corrective(s) pas encore réalisée(s)`);
    }
    if (to === IncidentStatus.Closed) {
      const pending = await this.actions.countDocuments({ incidentId: doc._id, status: { $ne: ActionStatus.Verified } }).exec();
      if (pending) throw new BadRequestException(`${pending} action(s) corrective(s) pas encore vérifiée(s)`);
    }
  }

  private async notifyTransition(doc: IncidentDocument, from: IncidentStatus, to: IncidentStatus, by: string, comment?: string) {
    const base = { incidentId: doc._id };
    const ref = `${doc.reference} · ${doc.title}`;
    switch (to) {
      case IncidentStatus.Submitted: {
        const critical = doc.severity === Severity.Critical;
        await this.notifications.notifyRoles([Role.Supervisor, Role.HseManager], {
          ...base,
          kind: critical ? NotificationKind.IncidentCritical : NotificationKind.IncidentSubmitted,
          title: critical ? `Incident CRITIQUE à traiter : ${doc.title}` : `Nouveau rapport à valider : ${doc.title}`,
          body: [doc.reference, doc.place, from === IncidentStatus.Returned ? 'rapport corrigé' : ''].filter(Boolean).join(' · '),
        }, by);
        break;
      }
      case IncidentStatus.Returned:
        await this.notifications.notify([doc.reporterId], {
          ...base, kind: NotificationKind.IncidentReturned, title: `Rapport renvoyé : ${doc.title}`, body: comment ?? ref,
        }, by);
        break;
      case IncidentStatus.Approved:
        await this.notifications.notify([doc.reporterId], {
          ...base, kind: NotificationKind.IncidentApproved, title: `Rapport validé : ${doc.title}`, body: doc.reference,
        }, by);
        break;
      case IncidentStatus.Verification:
        await this.notifications.notifyRoles([Role.HseManager], {
          ...base, kind: NotificationKind.IncidentToVerify, title: `Incident à vérifier et clôturer : ${doc.title}`, body: doc.reference,
        }, by);
        break;
      case IncidentStatus.Closed:
        await this.notifications.notify([doc.reporterId], {
          ...base, kind: NotificationKind.IncidentClosed, title: `Incident clôturé : ${doc.title}`, body: doc.reference,
        }, by);
        break;
    }
  }

  // ---------- météo ----------

  /** Note la météo du lieu et de l'heure du signalement. Ne fait jamais échouer l'appelant ; reprise plus tard sans réseau. */
  async keepWeather(d: Pick<IncidentDocument, '_id' | 'location' | 'siteId' | 'occurredAt'>): Promise<'kept' | 'none' | 'failed'> {
    if (!this.weather.enabled) return 'none';
    try {
      const c = d.location?.coordinates;
      const site = c?.length === 2 ? null : d.siteId ? (await this.sites.position(String(d.siteId))) : null;
      const point = c?.length === 2 ? { lng: c[0], lat: c[1] } : site;
      if (!point) return 'none';
      const w = await this.weather.at(point, new Date(d.occurredAt));
      // Mise à jour ciblée : le rapport peut être modifié au même moment. Un déplacement entre-temps annule cette météo.
      const same = { _id: d._id, occurredAt: d.occurredAt, siteId: d.siteId ?? null };
      if (w) await this.incidents.updateOne(same, { $set: { weather: w } }).exec();
      else await this.incidents.updateOne(same, { $inc: { weatherTries: 1 } }).exec();
      return w ? 'kept' : 'none';
    } catch (e) {
      this.log.warn(`Météo du signalement non reçue : ${(e as Error).message}`);
      return 'failed';
    }
  }

  /** Signalements sans météo : anciens, ou faits sans réseau. Quelques-uns à la fois pour ménager le service gratuit. */
  async fillWeather(max = 40): Promise<number> {
    if (!this.weather.enabled) return 0;
    const docs = await this.incidents
      .find({ weather: null, status: { $ne: IncidentStatus.Draft }, $and: [{ $or: [{ weatherTries: { $lt: 3 } }, { weatherTries: { $exists: false } }] }, { $or: [{ siteId: { $ne: null } }, { location: { $ne: null } }] }] })
      .sort({ occurredAt: -1 }).limit(max).exec();
    let n = 0;
    for (const d of docs) {
      const r = await this.keepWeather(d);
      if (r === 'kept') n++;
      if (r === 'failed') break; // service en panne : inutile d'insister, la suite au prochain passage
    }
    return n;
  }

  // ---------- outils ----------

  private async assertSite(id: string, when: Date) {
    if (!(await this.sites.wasOpen(id, when))) throw new BadRequestException('Site inconnu ou fermé');
  }

  private async zoneOn(siteId: string | null | undefined, zoneId: string | null | undefined): Promise<Types.ObjectId | null> {
    if (!zoneId) return null;
    if (!siteId || !(await this.sites.hasZone(siteId, zoneId))) throw new BadRequestException('Zone inconnue sur ce site');
    return new Types.ObjectId(zoneId);
  }

  /** Un rapport envoyé doit avoir un titre. */
  private assertComplete(title: string | undefined) {
    if ((title ?? '').trim().length < 3) throw new BadRequestException('Un titre (au moins 3 caractères) est obligatoire pour envoyer le rapport');
  }

  async findVisible(user: AuthUser, id: string): Promise<IncidentDocument> {
    const doc = isValidObjectId(id) ? await this.incidents.findById(id).exec() : null;
    // 404 aussi quand l'incident existe mais n'est pas visible : on ne révèle pas son existence.
    if (!doc || (!SEE_ALL_ROLES.includes(user.role) && String(doc.reporterId) !== user.id)) {
      throw new NotFoundException('Incident introuvable');
    }
    return doc;
  }

  private async nextReference(year: number): Promise<string> {
    const c = await this.counters
      .findOneAndUpdate({ _id: `incident-${year}` }, { $inc: { seq: 1 } }, { upsert: true, new: true })
      .exec();
    return `INC-${year}-${String(c!.seq).padStart(4, '0')}`;
  }

  private allowed(rule: TransitionRule, doc: IncidentDocument, user: AuthUser): boolean {
    return rule.by.some((who) => (who === 'reporter' ? String(doc.reporterId) === user.id : who === user.role));
  }

  canEdit(doc: IncidentDocument, user: AuthUser): boolean {
    return String(doc.reporterId) === user.id && EDITABLE_STATUSES.includes(doc.status);
  }

  lookupUsers(docs: IncidentDocument[]): Promise<UserMap> {
    const ids = new Set<string>();
    for (const d of docs) {
      ids.add(String(d.reporterId));
      for (const h of d.history) ids.add(String(h.by));
    }
    return this.users.lookup(ids);
  }

  toResponse(d: IncidentDocument, map: UserMap, user: AuthUser): IncidentResponse {
    const coords = d.location?.coordinates;
    return {
      id: String(d._id),
      reference: d.reference,
      title: d.title,
      description: d.description,
      type: d.type,
      severity: d.severity,
      status: d.status,
      location: coords?.length === 2 ? { lng: coords[0], lat: coords[1] } : null,
      place: d.place,
      siteId: d.siteId ? String(d.siteId) : null,
      siteName: this.sites.name(d.siteId ? String(d.siteId) : null),
      zoneId: d.zoneId ? String(d.zoneId) : null,
      zoneName: this.sites.zoneName(d.zoneId),
      reporter: userRef(map, d.reporterId),
      occurredAt: d.occurredAt,
      createdAt: (d as any).createdAt,
      updatedAt: (d as any).updatedAt,
      history: d.history.map((h) => ({ at: h.at, by: userRef(map, h.by), from: h.from, to: h.to, comment: h.comment })),
      media: (d.media ?? []).map((m) => toMediaResponse(String(d._id), m)),
      aiDraft: toAiDraftResponse(d.aiDraft, (id) => this.sites.name(id), (id) => this.sites.zoneName(id)),
      evacuation: d.evacuation ? {
        status: d.evacuation.status, kind: d.evacuation.kind, siteId: d.evacuation.siteId ? String(d.evacuation.siteId) : null, siteName: this.sites.name(d.evacuation.siteId ? String(d.evacuation.siteId) : null),
        secondsLeft: d.evacuation.status === 'counting' && d.evacuation.at ? Math.max(0, Math.round((d.evacuation.at.getTime() - Date.now()) / 100) / 10) : 0,
        avoid: (d.evacuation.avoid ?? []).map(({ x, y }) => ({ x, y })), emergencyId: d.evacuation.emergencyId ? String(d.evacuation.emergencyId) : null,
      } : null,
      weather: toWeather(d.weather),
      allowedTransitions: TRANSITIONS.filter((r) => r.from === d.status && this.allowed(r, d, user)).map((r) => ({
        to: r.to,
        commentRequired: !!r.commentRequired,
      })),
      canEdit: this.canEdit(d, user),
      canSetZone: this.canSetZone(d, user),
    };
  }
}

/** Même forme que la météo d'un site : l'application lit les deux avec le même code. */
function toWeather(w: IncidentDocument['weather'] | undefined): IncidentWeatherResponse | null {
  if (!w) return null;
  const { at, temp, humidity, wind, gust, dust, heat, windLevel, sand, work } = w;
  return { at, temp, humidity, wind, gust, dust: dust ?? null, heat, windLevel, sand, work: { moderate: work } } as IncidentWeatherResponse;
}

export function toMediaResponse(incidentId: string, m: MediaItem): MediaResponse {
  const t = m.transcript ?? { status: TranscriptStatus.None, text: '', language: null, error: null };
  return {
    id: String(m._id),
    kind: m.kind,
    mimeType: m.mimeType,
    size: m.size,
    createdAt: m.createdAt,
    url: `/incidents/${incidentId}/media/${String(m._id)}`,
    transcript: { status: t.status, text: t.text ?? '', language: t.language ?? null, error: t.error ?? null },
    spokenLanguage: m.spokenLanguage ?? null,
  };
}

export function toAiDraftResponse(
  a: Incident['aiDraft'] | undefined,
  siteName: (id: string | null) => string | null = () => null,
  zoneName: (id: unknown) => string | null = () => null,
): AiDraftResponse {
  return {
    status: a?.status ?? 'none',
    error: a?.error ?? null,
    detectionRan: a?.detectionRan ?? false,
    detections: (a?.detections ?? []).map((x) => ({ mediaId: String(x.mediaId), label: x.label, confidence: x.confidence, box: x.box })),
    proposal: a?.proposal ?? null,
    suggestedSeverity: a?.suggestedSeverity ?? null,
    riskScore: a?.riskScore ?? null,
    riskReason: a?.riskReason ?? null,
    model: a?.model ?? null,
    generatedAt: a?.generatedAt ?? null,
    accepted: !!a?.acceptedAt,
    acceptedFields: a?.acceptedFields ?? [],
    missingFields: a?.missingFields ?? [],
    suggestedSiteId: a?.suggestedSiteId ? String(a.suggestedSiteId) : null,
    suggestedSiteName: siteName(a?.suggestedSiteId ? String(a.suggestedSiteId) : null),
    suggestedZoneId: a?.suggestedZoneId ? String(a.suggestedZoneId) : null,
    suggestedZoneName: zoneName(a?.suggestedZoneId),
    analyzedMedia: (a?.analyzedMedia ?? []).map(String),
  };
}
