import {
  BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { AuthUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { IncidentType, SEE_ALL_ROLES, Severity } from '../incidents/incident.enums';
import { Incident, MediaItem } from '../incidents/incident.schema';
import { IncidentsService } from '../incidents/incidents.service';
import { MEDIA_RULES, MediaKind, sniffImage, TranscriptStatus } from '../incidents/media/media.types';
import { NotificationKind } from '../notifications/notification.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { SitesService } from '../sites/sites.service';
import { StorageService } from '../storage/storage.service';
import { UsersService } from '../users/users.service';
import { userRef, UserRef } from '../users/users.lookup';
import { DEFAULT_CHECKLISTS } from './default-checklists';
import {
  ChecklistDto, CompleteInspectionDto, ListInspectionsQuery, PlanInspectionDto, ScheduleDto, StartInspectionDto,
} from './inspection.dto';
import {
  ChecklistDocument, ChecklistTemplate, Frequency, Inspection, InspectionDocument, InspectionSchedule, InspectionStatus, ScheduleDocument,
} from './inspection.schema';

export const PLANNER_ROLES = [Role.Supervisor, Role.HseManager, Role.Admin];
const INSPECTOR_ROLES = [Role.Inspector, Role.Supervisor, Role.HseManager];

const DAY = 86_400_000;
/** Inspections récurrentes créées d'avance, pour que l'inspecteur voie sa semaine. */
export const HORIZON_DAYS = 7;
/** Le planificateur et le responsable HSE sont prévenus après ce nombre de jours de retard. */
export const ESCALATE_AFTER_DAYS = 2;
const dayStart = (d: Date) => {
  const x = new Date(d);
  x.setUTCHours(0, 0, 0, 0);
  return x;
};
const startOfToday = () => dayStart(new Date());
/** 1 = lundi … 7 = dimanche */
const isoWeekday = (d: Date) => d.getUTCDay() || 7;
const slug = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'point';

export interface ChecklistResponse {
  id: string;
  name: string;
  description: string;
  items: { key: string; text: string; severity: string }[];
  active: boolean;
}

export interface InspectionResponse {
  id: string;
  title: string;
  templateId: string;
  items: { key: string; text: string; severity: string }[];
  siteId: string | null;
  siteName: string | null;
  assignee: UserRef | null;
  createdBy: UserRef | null;
  dueDate: Date;
  status: InspectionStatus;
  overdue: boolean;
  answers: { key: string; value: string; comment: string }[];
  note: string;
  completedAt: Date | null;
  /** Taux de conformité (points conformes / points évalués), en %. */
  score: number | null;
  nonConformities: number;
  incidentIds: string[];
  canComplete: boolean;
  spontaneous: boolean;
  scheduleId: string | null;
  photos: { id: string; itemKey: string; url: string }[];
}

export interface ScheduleResponse {
  id: string;
  title: string;
  templateId: string;
  siteId: string | null;
  siteName: string | null;
  assignee: UserRef | null;
  frequency: Frequency;
  weekday: number;
  dayOfMonth: number;
  startDate: Date;
  active: boolean;
  lastDueDate: Date | null;
  nextDueDate: Date | null;
}

/** Checklists et inspections planifiées. Un point non conforme ouvre un incident, envoyé au superviseur. */
@Injectable()
export class InspectionsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(InspectionsService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @InjectModel(ChecklistTemplate.name) private readonly checklists: Model<ChecklistTemplate>,
    @InjectModel(Inspection.name) private readonly inspections: Model<Inspection>,
    @InjectModel(InspectionSchedule.name) private readonly schedules: Model<InspectionSchedule>,
    @InjectModel(Incident.name) private readonly incidentModel: Model<Incident>,
    private readonly incidents: IncidentsService,
    private readonly users: UsersService,
    private readonly notifications: NotificationsService,
    private readonly sites: SitesService,
    private readonly storage: StorageService,
  ) {}

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.seedDefaults();
    } catch (e) {
      this.log.warn(`Checklists par défaut : ${(e as Error).message}`);
    }
    const tick = () => this.tick().catch((e) => this.log.warn(`Récurrences et rappels : ${(e as Error).message}`));
    tick();
    this.timer = setInterval(tick, 60 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Toutes les heures : crée les inspections récurrentes à venir, puis envoie rappels et escalades. */
  async tick(now = new Date()) {
    const created = await this.generateAll(now);
    const swept = await this.sweep(now);
    return { created, ...swept };
  }

  /** Crée les checklists de départ si aucune n'existe. */
  async seedDefaults(): Promise<number> {
    if (await this.checklists.countDocuments({}).exec()) return 0;
    for (const c of DEFAULT_CHECKLISTS) await this.checklists.create({ ...c, active: true, createdBy: null });
    return DEFAULT_CHECKLISTS.length;
  }

  // ---------- checklists ----------

  async listChecklists(includeInactive = false): Promise<ChecklistResponse[]> {
    const docs = await this.checklists.find(includeInactive ? {} : { active: true }).sort({ name: 1 }).exec();
    return docs.map(toChecklist);
  }

  async createChecklist(user: AuthUser, dto: ChecklistDto): Promise<ChecklistResponse> {
    const doc = await this.checklists.create({
      name: dto.name.trim(), description: dto.description?.trim() ?? '', items: normalizeItems(dto.items),
      active: dto.active ?? true, createdBy: new Types.ObjectId(user.id),
    });
    return toChecklist(doc);
  }

  async updateChecklist(id: string, dto: ChecklistDto): Promise<ChecklistResponse> {
    const doc = isValidObjectId(id) ? await this.checklists.findById(id).exec() : null;
    if (!doc) throw new NotFoundException('Checklist introuvable');
    doc.name = dto.name.trim();
    doc.description = dto.description?.trim() ?? '';
    doc.items = normalizeItems(dto.items) as any;
    if (dto.active !== undefined) doc.active = dto.active;
    await doc.save();
    return toChecklist(doc);
  }

  // ---------- inspections ----------

  async plan(user: AuthUser, dto: PlanInspectionDto): Promise<InspectionResponse> {
    const template = await this.checklists.findById(dto.templateId).exec();
    if (!template || !template.active) throw new BadRequestException('Checklist inconnue ou désactivée');
    const assignee = await this.users.findById(dto.assigneeId);
    if (!assignee || assignee.isActive === false || !INSPECTOR_ROLES.includes(assignee.role)) {
      throw new BadRequestException('Inspecteur inconnu, inactif ou non habilité');
    }
    if (dto.siteId && !(await this.sites.exists(dto.siteId))) throw new BadRequestException('Site inconnu');
    const due = new Date(dto.dueDate);
    if (due < startOfToday()) throw new BadRequestException('La date prévue ne peut pas être dans le passé');
    const doc = await this.inspections.create({
      templateId: template._id, title: template.name, items: template.items, siteId: dto.siteId ? new Types.ObjectId(dto.siteId) : null,
      assigneeId: assignee._id, createdBy: new Types.ObjectId(user.id), dueDate: due, status: InspectionStatus.Planned,
      answers: [], note: '', completedAt: null, incidentIds: [],
    });
    await this.notifyAssigned(doc, user.id);
    return (await this.toResponses([doc], user))[0];
  }

  private notifyAssigned(doc: InspectionDocument, by?: string) {
    const site = this.sites.name(doc.siteId ? String(doc.siteId) : null);
    return this.notifications.notify([doc.assigneeId], {
      kind: NotificationKind.InspectionAssigned,
      title: `Inspection à faire : ${doc.title}`,
      body: [site, `avant le ${doc.dueDate.toLocaleDateString('fr-FR')}`].filter(Boolean).join(' · '),
      targetId: doc._id,
    }, by);
  }

  /** Inspection lancée sur le terrain par l'inspecteur lui-même, à rendre aujourd'hui. */
  async start(user: AuthUser, dto: StartInspectionDto): Promise<InspectionResponse> {
    if (!INSPECTOR_ROLES.includes(user.role)) throw new ForbiddenException('Réservé aux inspecteurs');
    const template = await this.checklists.findById(dto.templateId).exec();
    if (!template || !template.active) throw new BadRequestException('Checklist inconnue ou désactivée');
    if (dto.siteId && !(await this.sites.exists(dto.siteId))) throw new BadRequestException('Site inconnu');
    const me = new Types.ObjectId(user.id);
    const doc = await this.inspections.create({
      templateId: template._id, title: template.name, items: template.items, siteId: dto.siteId ? new Types.ObjectId(dto.siteId) : null,
      assigneeId: me, createdBy: me, dueDate: startOfToday(), status: InspectionStatus.Planned,
      answers: [], note: '', completedAt: null, incidentIds: [], photos: [], spontaneous: true,
    });
    return (await this.toResponses([doc], user))[0];
  }

  // ---------- récurrences ----------

  async createSchedule(user: AuthUser, dto: ScheduleDto): Promise<ScheduleResponse> {
    const template = await this.checklists.findById(dto.templateId).exec();
    if (!template || !template.active) throw new BadRequestException('Checklist inconnue ou désactivée');
    const assignee = await this.users.findById(dto.assigneeId);
    if (!assignee || assignee.isActive === false || !INSPECTOR_ROLES.includes(assignee.role)) {
      throw new BadRequestException('Inspecteur inconnu, inactif ou non habilité');
    }
    if (dto.siteId && !(await this.sites.exists(dto.siteId))) throw new BadRequestException('Site inconnu');
    const start = dto.startDate ? dayStart(new Date(dto.startDate)) : startOfToday();
    if (start < startOfToday()) throw new BadRequestException('La date de début ne peut pas être dans le passé');
    const doc = await this.schedules.create({
      templateId: template._id, siteId: dto.siteId ? new Types.ObjectId(dto.siteId) : null, assigneeId: assignee._id,
      createdBy: new Types.ObjectId(user.id), frequency: dto.frequency, weekday: dto.weekday ?? 1, dayOfMonth: dto.dayOfMonth ?? 1,
      startDate: start, active: true, lastDueDate: null,
    });
    await this.generate(doc, new Date());
    return (await this.toSchedules([doc]))[0];
  }

  async listSchedules(): Promise<ScheduleResponse[]> {
    return this.toSchedules(await this.schedules.find({}).sort({ createdAt: -1 }).exec());
  }

  /** Suspendre ou reprendre ; une récurrence suspendue ne crée plus d'inspection (les déjà créées restent). */
  async setScheduleActive(id: string, active: boolean): Promise<ScheduleResponse> {
    const doc = isValidObjectId(id) ? await this.schedules.findById(id).exec() : null;
    if (!doc) throw new NotFoundException('Récurrence introuvable');
    doc.active = active;
    await doc.save();
    if (active) await this.generate(doc, new Date());
    return (await this.toSchedules([doc]))[0];
  }

  async generateAll(now = new Date()): Promise<number> {
    let n = 0;
    for (const s of await this.schedules.find({ active: true }).exec()) n += await this.generate(s, now);
    return n;
  }

  /** Échéances d'une récurrence entre deux jours inclus. */
  private occurrences(s: ScheduleDocument, from: Date, to: Date): Date[] {
    const out: Date[] = [];
    for (let d = dayStart(from); d <= to; d = new Date(d.getTime() + DAY)) {
      if (s.frequency === Frequency.Weekly ? isoWeekday(d) === s.weekday : d.getUTCDate() === s.dayOfMonth) out.push(d);
    }
    return out;
  }

  private nextFrom(s: ScheduleDocument, now: Date): Date {
    const today = dayStart(now);
    const afterLast = s.lastDueDate ? new Date(dayStart(s.lastDueDate).getTime() + DAY) : s.startDate;
    return new Date(Math.max(today.getTime(), dayStart(s.startDate).getTime(), afterLast.getTime()));
  }

  /** Crée les inspections de la récurrence qui tombent dans les {@link HORIZON_DAYS} prochains jours. */
  private async generate(s: ScheduleDocument, now: Date): Promise<number> {
    if (!s.active) return 0;
    const template = await this.checklists.findById(s.templateId).exec();
    if (!template || !template.active) return 0;
    const dates = this.occurrences(s, this.nextFrom(s, now), new Date(dayStart(now).getTime() + HORIZON_DAYS * DAY));
    for (const due of dates) {
      const doc = await this.inspections.create({
        templateId: template._id, title: template.name, items: template.items, siteId: s.siteId, assigneeId: s.assigneeId,
        createdBy: s.createdBy, dueDate: due, status: InspectionStatus.Planned, answers: [], note: '', completedAt: null,
        incidentIds: [], photos: [], scheduleId: s._id,
      });
      await this.notifyAssigned(doc);
    }
    if (dates.length) {
      s.lastDueDate = dates[dates.length - 1];
      await s.save();
    }
    return dates.length;
  }

  // ---------- rappels et escalade ----------

  /** Rappel à l'inspecteur la veille de l'échéance ; après {@link ESCALATE_AFTER_DAYS} jours de retard, le planificateur et le responsable HSE sont prévenus. */
  async sweep(now = new Date()): Promise<{ reminded: number; escalated: number }> {
    const today = dayStart(now);
    const tomorrow = new Date(today.getTime() + DAY);
    const soon = await this.inspections.find({
      status: InspectionStatus.Planned, reminderSentAt: null, dueDate: { $gte: tomorrow, $lt: new Date(tomorrow.getTime() + DAY) },
    }).exec();
    for (const d of soon) {
      d.reminderSentAt = now;
      await d.save();
      const site = this.sites.name(d.siteId ? String(d.siteId) : null);
      await this.notifications.notify([d.assigneeId], {
        kind: NotificationKind.InspectionReminder,
        title: `Demain : ${d.title}`,
        body: site ? `Inspection prévue à ${site}` : 'Inspection prévue demain',
        targetId: d._id,
      });
    }
    const late = await this.inspections.find({
      status: InspectionStatus.Planned, escalatedAt: null, dueDate: { $lte: new Date(today.getTime() - ESCALATE_AFTER_DAYS * DAY) },
    }).exec();
    if (late.length) {
      const map = await this.users.lookup(late.map((d) => String(d.assigneeId)));
      for (const d of late) {
        d.escalatedAt = now;
        await d.save();
        const days = Math.round((today.getTime() - dayStart(d.dueDate).getTime()) / DAY);
        const who = userRef(map, d.assigneeId)?.fullName ?? 'l’inspecteur';
        const n = {
          kind: NotificationKind.InspectionOverdue,
          title: `Inspection en retard : ${d.title}`,
          body: `${who} · ${days} jours de retard`,
          targetId: d._id,
        };
        await this.notifications.notify([d.createdBy, d.assigneeId], n);
        await this.notifications.notifyRoles([Role.HseManager], n);
      }
    }
    return { reminded: soon.length, escalated: late.length };
  }

  // ---------- photos des non-conformités ----------

  async addPhoto(user: AuthUser, id: string, itemKey: string, file: { buffer?: Buffer; size?: number } | undefined) {
    if (!file?.buffer?.length) throw new BadRequestException('Aucune photo reçue (champ « file »)');
    const doc = await this.findVisible(user, id);
    if (String(doc.assigneeId) !== user.id) throw new ForbiddenException('Seul l’inspecteur désigné peut ajouter des photos');
    if (doc.status !== InspectionStatus.Planned) throw new BadRequestException('Inspection déjà rendue');
    if (!doc.items.some((i) => i.key === itemKey)) throw new BadRequestException('Point de checklist inconnu');
    const mime = sniffImage(file.buffer);
    if (!mime) throw new BadRequestException("Le fichier n'est pas une image valide (JPEG, PNG ou WebP)");
    const rule = MEDIA_RULES[MediaKind.Photo];
    if (file.buffer.length > rule.maxBytes) throw new BadRequestException(`Photo trop lourde (max ${rule.maxBytes / 1024 / 1024} Mo)`);
    const photoId = new Types.ObjectId();
    const objectKey = `inspections/${doc._id}/${photoId}-${randomUUID().slice(0, 8)}.${rule.ext[mime]}`;
    await this.storage.put(objectKey, file.buffer);
    const old = (doc.photos ?? []).filter((p) => p.itemKey === itemKey);
    doc.photos = [...(doc.photos ?? []).filter((p) => p.itemKey !== itemKey),
      { _id: photoId, itemKey, objectKey, mimeType: mime, size: file.buffer.length, createdAt: new Date() }] as any;
    await doc.save();
    for (const p of old) await this.storage.delete(p.objectKey).catch(() => undefined);
    return { id: String(photoId), itemKey, url: `/inspections/${doc._id}/photos/${photoId}` };
  }

  async photo(user: AuthUser, id: string, photoId: string) {
    const doc = await this.findVisible(user, id);
    const p = (doc.photos ?? []).find((x) => String(x._id) === photoId);
    if (!p) throw new NotFoundException('Photo introuvable');
    return { ...(await this.storage.read(p.objectKey)), mimeType: p.mimeType };
  }

  /** Recopie la photo du point dans l'incident ouvert, pour que le superviseur la voie. */
  private async attachPhoto(incidentId: string, p: { objectKey: string; mimeType: string; size: number }, userId: string) {
    const buf = await this.storage.readBuffer(p.objectKey);
    const mediaId = new Types.ObjectId();
    const ext = MEDIA_RULES[MediaKind.Photo].ext[p.mimeType] ?? 'jpg';
    const objectKey = `incidents/${incidentId}/${mediaId}-${randomUUID().slice(0, 8)}.${ext}`;
    await this.storage.put(objectKey, buf);
    const inc = await this.incidentModel.findById(incidentId).exec();
    if (!inc) return;
    inc.media.push({
      _id: mediaId, kind: MediaKind.Photo, objectKey, mimeType: p.mimeType, size: p.size, uploadedBy: new Types.ObjectId(userId),
      createdAt: new Date(), spokenLanguage: null, transcript: { status: TranscriptStatus.None, text: '', language: null, error: null },
    } as MediaItem);
    await inc.save();
  }

  async list(user: AuthUser, q: ListInspectionsQuery): Promise<InspectionResponse[]> {
    const filter: FilterQuery<Inspection> = {};
    if (q.scope !== 'all' || !SEE_ALL_ROLES.includes(user.role)) filter.assigneeId = new Types.ObjectId(user.id);
    if (q.status === 'overdue') {
      filter.status = InspectionStatus.Planned;
      filter.dueDate = { $lte: new Date(startOfToday().getTime() - 1) };
    } else if (q.status) filter.status = q.status;
    const docs = await this.inspections.find(filter).sort({ dueDate: 1 }).limit(300).exec();
    return this.toResponses(docs, user);
  }

  async get(user: AuthUser, id: string): Promise<InspectionResponse> {
    return (await this.toResponses([await this.findVisible(user, id)], user))[0];
  }

  /** L'inspecteur rend la checklist ; chaque point non conforme ouvre un incident envoyé au superviseur. */
  async complete(user: AuthUser, id: string, dto: CompleteInspectionDto): Promise<InspectionResponse> {
    const doc = await this.findVisible(user, id);
    if (String(doc.assigneeId) !== user.id) throw new ForbiddenException('Seul l’inspecteur désigné peut rendre cette inspection');
    if (doc.status !== InspectionStatus.Planned) throw new BadRequestException('Inspection déjà rendue');
    const byKey = new Map(dto.answers.map((a) => [a.key, a]));
    const missing = doc.items.filter((i) => !byKey.has(i.key));
    if (missing.length) throw new BadRequestException(`Points sans réponse : ${missing.map((m) => m.text).join(' ; ')}`);
    const bad = doc.items.filter((i) => byKey.get(i.key)!.value === 'nok' && !byKey.get(i.key)!.comment?.trim());
    if (bad.length) throw new BadRequestException(`Décrivez chaque non-conformité : ${bad.map((b) => b.text).join(' ; ')}`);
    const photoOf = (key: string) => (doc.photos ?? []).find((p) => p.itemKey === key);
    const noPhoto = doc.items.filter((i) => byKey.get(i.key)!.value === 'nok' && !photoOf(i.key));
    if (noPhoto.length) throw new BadRequestException(`Ajoutez une photo pour chaque non-conformité : ${noPhoto.map((b) => b.text).join(' ; ')}`);

    doc.answers = doc.items.map((i) => ({ key: i.key, value: byKey.get(i.key)!.value, comment: byKey.get(i.key)!.comment?.trim() ?? '' })) as any;
    doc.note = dto.note?.trim() ?? '';
    doc.completedAt = new Date();
    doc.status = InspectionStatus.Done;

    const siteName = this.sites.name(doc.siteId ? String(doc.siteId) : null);
    for (const item of doc.items) {
      const a = byKey.get(item.key)!;
      if (a.value !== 'nok') continue;
      const { incident } = await this.incidents.create(user, {
        title: `Non-conformité : ${item.text}`.slice(0, 150),
        description: `Relevé lors de l'inspection « ${doc.title} »${siteName ? ` (${siteName})` : ''}.\n${a.comment}`,
        type: guessType(item.text),
        severity: (item.severity as Severity) ?? Severity.Medium,
        siteId: doc.siteId ? String(doc.siteId) : undefined,
        place: siteName ?? '',
        submit: true,
      });
      doc.incidentIds.push(new Types.ObjectId(incident.id));
      const p = photoOf(item.key);
      if (p) await this.attachPhoto(incident.id, p, user.id).catch((e) => this.log.warn(`Photo non recopiée : ${(e as Error).message}`));
    }
    await doc.save();
    const nok = doc.answers.filter((x) => x.value === 'nok').length;
    const done = {
      kind: NotificationKind.InspectionDone,
      title: `Inspection rendue : ${doc.title}`,
      body: nok ? `${nok} non-conformité(s), incident(s) ouvert(s)` : 'Tout est conforme',
      targetId: doc._id,
    };
    // Une inspection spontanée n'a pas de planificateur : les superviseurs sont prévenus.
    if (doc.spontaneous) await this.notifications.notifyRoles([Role.Supervisor], done, user.id);
    else await this.notifications.notify([doc.createdBy], done, user.id);
    return (await this.toResponses([doc], user))[0];
  }

  private async findVisible(user: AuthUser, id: string): Promise<InspectionDocument> {
    const doc = isValidObjectId(id) ? await this.inspections.findById(id).exec() : null;
    const mine = doc && (String(doc.assigneeId) === user.id || String(doc.createdBy) === user.id);
    if (!doc || (!mine && !SEE_ALL_ROLES.includes(user.role))) throw new NotFoundException('Inspection introuvable');
    return doc;
  }

  private async toResponses(docs: InspectionDocument[], user: AuthUser): Promise<InspectionResponse[]> {
    const map = await this.users.lookup(docs.flatMap((d) => [String(d.assigneeId), String(d.createdBy)]));
    const today = startOfToday();
    return docs.map((d) => {
      const ok = d.answers.filter((a) => a.value === 'ok').length;
      const nok = d.answers.filter((a) => a.value === 'nok').length;
      return {
        id: String(d._id),
        title: d.title,
        templateId: String(d.templateId),
        items: d.items.map((i) => ({ key: i.key, text: i.text, severity: i.severity })),
        siteId: d.siteId ? String(d.siteId) : null,
        siteName: this.sites.name(d.siteId ? String(d.siteId) : null),
        assignee: userRef(map, d.assigneeId),
        createdBy: userRef(map, d.createdBy),
        dueDate: d.dueDate,
        status: d.status,
        overdue: d.status === InspectionStatus.Planned && d.dueDate < today,
        answers: d.answers.map((a) => ({ key: a.key, value: a.value, comment: a.comment ?? '' })),
        note: d.note ?? '',
        completedAt: d.completedAt ?? null,
        score: ok + nok ? Math.round((ok / (ok + nok)) * 100) : null,
        nonConformities: nok,
        incidentIds: (d.incidentIds ?? []).map(String),
        canComplete: d.status === InspectionStatus.Planned && String(d.assigneeId) === user.id,
        spontaneous: !!d.spontaneous,
        scheduleId: d.scheduleId ? String(d.scheduleId) : null,
        photos: (d.photos ?? []).map((p) => ({ id: String(p._id), itemKey: p.itemKey, url: `/inspections/${d._id}/photos/${p._id}` })),
      };
    });
  }

  private async toSchedules(docs: ScheduleDocument[]): Promise<ScheduleResponse[]> {
    const map = await this.users.lookup(docs.map((d) => String(d.assigneeId)));
    const names = new Map((await this.checklists.find({ _id: { $in: docs.map((d) => d.templateId) } }).exec()).map((c) => [String(c._id), c.name]));
    const now = new Date();
    return docs.map((d) => {
      const from = this.nextFrom(d, now);
      const next = d.active ? this.occurrences(d, from, new Date(from.getTime() + 40 * DAY))[0] ?? null : null;
      return {
        id: String(d._id), title: names.get(String(d.templateId)) ?? 'Checklist supprimée', templateId: String(d.templateId),
        siteId: d.siteId ? String(d.siteId) : null, siteName: this.sites.name(d.siteId ? String(d.siteId) : null),
        assignee: userRef(map, d.assigneeId), frequency: d.frequency, weekday: d.weekday, dayOfMonth: d.dayOfMonth,
        startDate: d.startDate, active: d.active, lastDueDate: d.lastDueDate ?? null, nextDueDate: next,
      };
    });
  }
}

function normalizeItems(items: { key?: string; text: string; severity?: string }[]) {
  const seen = new Set<string>();
  return items.map((i, n) => {
    let key = slug(i.key || i.text);
    if (seen.has(key)) key = `${key}-${n + 1}`;
    seen.add(key);
    return { key, text: i.text.trim(), severity: i.severity ?? 'medium' };
  });
}

function toChecklist(d: ChecklistDocument): ChecklistResponse {
  return {
    id: String(d._id), name: d.name, description: d.description ?? '', active: d.active,
    items: d.items.map((i) => ({ key: i.key, text: i.text, severity: i.severity })),
  };
}

/** Type d'incident le plus probable d'après le libellé du point. */
function guessType(text: string): IncidentType {
  const t = text.toLowerCase();
  if (/casque|gilet|epi|lunette|chaussure|gant|h2s/.test(t)) return IncidentType.Ppe;
  if (/feu|extincteur|incendie|chaud/.test(t)) return IncidentType.Fire;
  if (/fuite|bride|vanne/.test(t)) return IncidentType.Leak;
  if (/r[ée]tention|d[ée]versement|antipollution/.test(t)) return IncidentType.Spill;
  if (/hauteur|harnais|garde-corps|[ée]chafaud/.test(t)) return IncidentType.Fall;
  if (/[ée]lectri|terre|c[âa]ble|consignation/.test(t)) return IncidentType.Electrical;
  return IncidentType.Other;
}
