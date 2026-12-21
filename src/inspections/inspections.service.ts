import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { AuthUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { IncidentType, SEE_ALL_ROLES, Severity } from '../incidents/incident.enums';
import { IncidentsService } from '../incidents/incidents.service';
import { NotificationKind } from '../notifications/notification.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { SitesService } from '../sites/sites.service';
import { UsersService } from '../users/users.service';
import { userRef, UserRef } from '../users/users.lookup';
import { DEFAULT_CHECKLISTS } from './default-checklists';
import { ChecklistDto, CompleteInspectionDto, ListInspectionsQuery, PlanInspectionDto } from './inspection.dto';
import { ChecklistDocument, ChecklistTemplate, Inspection, InspectionDocument, InspectionStatus } from './inspection.schema';

export const PLANNER_ROLES = [Role.Supervisor, Role.HseManager, Role.Admin];
const INSPECTOR_ROLES = [Role.Inspector, Role.Supervisor, Role.HseManager];

const startOfToday = () => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
};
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
}

/** Checklists et inspections planifiées. Un point non conforme ouvre un incident, envoyé au superviseur. */
@Injectable()
export class InspectionsService implements OnApplicationBootstrap {
  private readonly log = new Logger(InspectionsService.name);

  constructor(
    @InjectModel(ChecklistTemplate.name) private readonly checklists: Model<ChecklistTemplate>,
    @InjectModel(Inspection.name) private readonly inspections: Model<Inspection>,
    private readonly incidents: IncidentsService,
    private readonly users: UsersService,
    private readonly notifications: NotificationsService,
    private readonly sites: SitesService,
  ) {}

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.seedDefaults();
    } catch (e) {
      this.log.warn(`Checklists par défaut : ${(e as Error).message}`);
    }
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
    const site = this.sites.name(dto.siteId ?? null);
    await this.notifications.notify([assignee._id], {
      kind: NotificationKind.InspectionAssigned,
      title: `Inspection à faire : ${template.name}`,
      body: [site, `avant le ${due.toLocaleDateString('fr-FR')}`].filter(Boolean).join(' · '),
      targetId: doc._id,
    }, user.id);
    return (await this.toResponses([doc], user))[0];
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
    }
    await doc.save();
    const nok = doc.answers.filter((x) => x.value === 'nok').length;
    await this.notifications.notify([doc.createdBy], {
      kind: NotificationKind.InspectionDone,
      title: `Inspection rendue : ${doc.title}`,
      body: nok ? `${nok} non-conformité(s), incident(s) ouvert(s)` : 'Tout est conforme',
      targetId: doc._id,
    }, user.id);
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
