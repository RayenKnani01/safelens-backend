import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model, Types } from 'mongoose';
import { AuthUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { decidesOn } from '../common/site-scope';
import { Emergency } from '../emergencies/emergency.schema';
import { ActionStatus, CorrectiveAction } from '../incidents/actions/action.schema';
import { IncidentStatus, IncidentType, SEE_ALL_ROLES, Severity } from '../incidents/incident.enums';
import { Incident } from '../incidents/incident.schema';
import { Inspection, InspectionSchedule, InspectionStatus } from '../inspections/inspection.schema';
import { Permit, PermitStatus } from '../permits/permit.schema';
import { PermitsService } from '../permits/permits.service';
import { PpeService } from '../ppe/ppe.service';
import { CreateSiteDto, LayoutDto, UpdateSiteDto, ZoneDto } from '../sites/site.dto';
import { MarkerKind, Site, SiteDocument, SiteZone, ZoneKind } from '../sites/site.schema';
import { SiteResponse, SitesService } from '../sites/sites.service';
import { StorageService } from '../storage/storage.service';
import { cleanPhoto } from '../users/photo';
import { isUsable, photoPath, userSiteIds } from '../users/user.schema';
import { UsersService } from '../users/users.service';
import { WeatherService } from '../weather/weather.service';
import { MonthFacts, Score, SCORE_RULES, ScoreLevel, scoreMonth } from './site-score';

export const PLAN_MAX_BYTES = 8 * 1024 * 1024;
/** Le site réduit les grands plans avant l'envoi ; au-delà, l'image pourrait saturer la mémoire d'un téléphone. */
export const PLAN_MAX_SIDE = 4096;
const MAX_ZONES = 80;
const DAY = 86_400_000;
const ZONE_MONTHS = 12;
const MONTHS_FR = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const OPEN = [IncidentStatus.Submitted, IncidentStatus.Returned, IncidentStatus.Approved, IncidentStatus.ActionsInProgress, IncidentStatus.Verification];
const S = PermitStatus;
/** Permis qui empêchent de fermer le site : quelqu'un travaille, va travailler, ou doit rendre la zone. */
const PERMIT_OPEN = [S.Requested, S.HseReview, S.Approved, S.Active, S.Suspended, S.HandedBack];

export interface PlanView { url: string; width: number; height: number; at: Date }
export interface SiteDetail extends SiteResponse {
  zones: { id: string; name: string; kind: ZoneKind; x: number | null; y: number | null }[];
  plan: PlanView | null;
  markers: { kind: MarkerKind; label: string; x: number; y: number }[];
  closedReason: string;
  /** manage : modifier, fermer. edit : zones, plan, consignes d'urgence. */
  can: { manage: boolean; edit: boolean };
}
export interface MonthScore { month: string; label: string; score: number | null; level: ScoreLevel | null }
export interface SiteScore { siteId: string; siteName: string; current: Score; trend: MonthScore[] }
export interface ClosingCheck {
  /** Ce qui empêche de fermer. */
  emergency: boolean; permits: number;
  /** Ce qui restera à finir ou sera arrêté. */
  openIncidents: number; openActions: number; inspections: number; schedules: number; people: number;
}

const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const id = (v: string) => new Types.ObjectId(v);
/** Une échéance court jusqu'à la fin de son jour. */
const passed = (due: Date, at: Date) => due.getTime() + DAY <= at.getTime();
const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Gestion des sites : fiche, zones, plan, page de synthèse et note de sécurité. */
@Injectable()
export class SiteBoardService {
  constructor(
    @InjectModel(Site.name) private readonly model: Model<Site>,
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    @InjectModel(CorrectiveAction.name) private readonly actions: Model<CorrectiveAction>,
    @InjectModel(Inspection.name) private readonly inspections: Model<Inspection>,
    @InjectModel(InspectionSchedule.name) private readonly schedules: Model<InspectionSchedule>,
    @InjectModel(Permit.name) private readonly permitDocs: Model<Permit>,
    @InjectModel(Emergency.name) private readonly emergencies: Model<Emergency>,
    private readonly sites: SitesService,
    private readonly users: UsersService,
    private readonly permits: PermitsService,
    private readonly ppe: PpeService,
    private readonly weather: WeatherService,
    private readonly storage: StorageService,
  ) {}

  // ---------- droits ----------

  /** L'encadrement voit tous les sites ; un inspecteur, les siens. */
  private async visible(user: AuthUser, siteId: string): Promise<SiteDocument> {
    const d = await this.sites.find(siteId);
    if (!SEE_ALL_ROLES.includes(user.role) && !user.siteIds?.includes(siteId)) throw new ForbiddenException('Ce site n’est pas le vôtre');
    return d;
  }

  private canEdit(user: AuthUser, siteId: string) {
    return user.role === Role.Admin || decidesOn(user, siteId);
  }

  private async editable(user: AuthUser, siteId: string): Promise<SiteDocument> {
    const d = await this.sites.find(siteId);
    if (!this.canEdit(user, siteId)) throw new ForbiddenException('Réservé aux responsables du site');
    if (d.active === false) throw new ConflictException('Ce site est fermé');
    return d;
  }

  // ---------- fiche ----------

  detail(d: SiteDocument, user: AuthUser): SiteDetail {
    const siteId = String(d._id);
    const at = new Map((d.zones ?? []).map((z) => [String(z._id), z]));
    return {
      ...this.sites.toResponse(d),
      zones: this.sites.toResponse(d).zones.map((z) => ({ ...z, x: at.get(z.id)?.x ?? null, y: at.get(z.id)?.y ?? null })),
      plan: d.plan ? { url: `/sites/${siteId}/plan?v=${planVersion(d.plan.objectKey)}`, width: d.plan.width, height: d.plan.height, at: d.plan.at } : null,
      markers: (d.markers ?? []).map((m) => ({ kind: m.kind, label: m.label ?? '', x: m.x, y: m.y })),
      closedReason: d.closedReason ?? '',
      can: { manage: user.role === Role.Admin, edit: d.active !== false && this.canEdit(user, siteId) },
    };
  }

  async get(user: AuthUser, siteId: string): Promise<SiteDetail> {
    return this.detail(await this.visible(user, siteId), user);
  }

  async create(user: AuthUser, dto: CreateSiteDto): Promise<SiteDetail> {
    const s = await this.sites.create(dto);
    void this.weather.refresh(true).catch(() => undefined); // la météo du nouveau site, sans attendre une demi-heure
    return this.get(user, s.id);
  }

  async update(user: AuthUser, siteId: string, dto: UpdateSiteDto): Promise<SiteDetail> {
    await this.sites.update(siteId, dto);
    if (dto.lat !== undefined) void this.weather.refresh(true).catch(() => undefined);
    return this.get(user, siteId);
  }

  // ---------- fermeture ----------

  async closing(siteId: string): Promise<ClosingCheck> {
    await this.sites.find(siteId);
    const at = { siteId: id(siteId) };
    const docs = await this.incidents.find({ ...at, status: { $ne: IncidentStatus.Draft } }).exec();
    const [emergency, permits, late, openActions, inspections, schedules, users] = await Promise.all([
      this.emergencies.countDocuments({ ...at, active: true }).exec(),
      this.permitDocs.countDocuments({ ...at, status: { $in: PERMIT_OPEN } }).exec(),
      this.permitDocs.countDocuments({ ...at, status: S.Expired, startedAt: { $ne: null } }).exec(),
      docs.length ? this.actions.countDocuments({ incidentId: { $in: docs.map((d) => d._id) }, status: { $ne: ActionStatus.Verified } }).exec() : 0,
      this.inspections.countDocuments({ ...at, status: InspectionStatus.Planned }).exec(),
      this.schedules.countDocuments({ ...at, active: true }).exec(),
      this.users.list(),
    ]);
    return {
      emergency: emergency > 0, permits: permits + late, openIncidents: docs.filter((d) => OPEN.includes(d.status)).length, openActions, inspections, schedules,
      people: users.filter((u) => isUsable(u) && userSiteIds(u).includes(siteId)).length,
    };
  }

  /** Le site disparaît des choix. Ses incidents, permis et inspections restent, et les actions en cours se terminent normalement. */
  async close(user: AuthUser, siteId: string, reason: string): Promise<SiteDetail> {
    const d = await this.sites.find(siteId);
    if (d.active === false) throw new ConflictException('Ce site est déjà fermé');
    const c = await this.closing(siteId);
    if (c.emergency) throw new ConflictException('Une urgence ou un exercice est en cours sur ce site');
    if (c.permits) throw new ConflictException(`${c.permits} permis en cours sur ce site : terminez-les ou annulez-les d’abord`);
    for (const s of await this.schedules.find({ siteId: id(siteId), active: true }).exec()) await this.schedules.updateOne({ _id: s._id }, { $set: { active: false } }).exec();
    await this.model.updateOne({ _id: d._id }, { $set: { active: false, closedAt: new Date(), closedReason: reason } }).exec();
    return this.get(user, siteId);
  }

  async reopen(user: AuthUser, siteId: string): Promise<SiteDetail> {
    const d = await this.sites.find(siteId);
    if (d.active !== false) throw new ConflictException('Ce site est déjà ouvert');
    await this.model.updateOne({ _id: d._id }, { $set: { active: true, closedAt: null, closedReason: '' } }).exec();
    void this.weather.refresh(true).catch(() => undefined);
    return this.get(user, siteId);
  }

  // ---------- zones ----------

  async addZone(user: AuthUser, siteId: string, dto: ZoneDto): Promise<SiteDetail> {
    const d = await this.editable(user, siteId);
    const zones = [...(d.zones ?? [])];
    const same = zones.find((z) => fold(z.name) === fold(dto.name));
    if (same && !same.removed) throw new ConflictException(`La zone « ${same.name} » existe déjà`);
    if (!same && zones.filter((z) => !z.removed).length >= MAX_ZONES) throw new BadRequestException(`${MAX_ZONES} zones au plus par site`);
    // Une zone retirée puis recréée retrouve son historique.
    if (same) Object.assign(same, { name: dto.name, kind: dto.kind, removed: false });
    else zones.push({ _id: new Types.ObjectId(), name: dto.name, kind: dto.kind, x: null, y: null, removed: false } as SiteZone);
    return this.saveZones(user, d, zones);
  }

  async updateZone(user: AuthUser, siteId: string, zoneId: string, dto: ZoneDto): Promise<SiteDetail> {
    const d = await this.editable(user, siteId);
    const zones = [...(d.zones ?? [])], z = this.zoneOf(zones, zoneId);
    const same = zones.find((o) => o !== z && fold(o.name) === fold(dto.name));
    if (same) throw new ConflictException(same.removed ? `Une zone retirée porte déjà ce nom : « ${same.name} »` : `La zone « ${same.name} » existe déjà`);
    Object.assign(z, { name: dto.name, kind: dto.kind });
    return this.saveZones(user, d, zones);
  }

  /** Retirée des choix et du plan ; les signalements qui la citent gardent son nom. */
  async removeZone(user: AuthUser, siteId: string, zoneId: string): Promise<SiteDetail> {
    const d = await this.editable(user, siteId);
    const zones = [...(d.zones ?? [])];
    Object.assign(this.zoneOf(zones, zoneId), { removed: true, x: null, y: null });
    return this.saveZones(user, d, zones);
  }

  private zoneOf(zones: SiteZone[], zoneId: string): SiteZone {
    const z = zones.find((o) => String(o._id) === zoneId && !o.removed);
    if (!z) throw new NotFoundException('Zone introuvable');
    return z;
  }

  private async saveZones(user: AuthUser, d: SiteDocument, zones: SiteZone[]): Promise<SiteDetail> {
    await this.model.updateOne({ _id: d._id }, { $set: { zones: zones.map(plainZone) } }).exec();
    const after = await this.sites.find(String(d._id));
    this.sites.remember(after);
    return this.detail(after, user);
  }

  // ---------- plan ----------

  async setPlan(user: AuthUser, siteId: string, file?: { buffer?: Buffer }): Promise<SiteDetail> {
    const d = await this.editable(user, siteId);
    if (!file?.buffer?.length) throw new BadRequestException('Aucun fichier reçu (champ « file »)');
    const image = cleanPhoto(file.buffer);
    if (!image) throw new BadRequestException('Le plan doit être une image JPEG ou PNG. Un PDF s’enregistre d’abord en image.');
    if (Math.max(image.width, image.height) > PLAN_MAX_SIDE) throw new BadRequestException(`Plan trop grand (max ${PLAN_MAX_SIDE} pixels de côté)`);
    const objectKey = `sites/${siteId}/${randomUUID()}.${image.ext}`;
    await this.storage.put(objectKey, image.data);
    try {
      await this.model.updateOne({ _id: d._id }, { $set: { plan: { objectKey, width: image.width, height: image.height, at: new Date(), by: id(user.id) } } }).exec();
    } catch (e) {
      await this.storage.delete(objectKey);
      throw e;
    }
    if (d.plan?.objectKey && d.plan.objectKey !== objectKey) await this.storage.delete(d.plan.objectKey);
    return this.get(user, siteId);
  }

  /** Le plan et ce qui est posé dessus. Les zones restent. */
  async removePlan(user: AuthUser, siteId: string): Promise<SiteDetail> {
    const d = await this.editable(user, siteId);
    const zones = (d.zones ?? []).map((z) => ({ ...plainZone(z), x: null, y: null }));
    const key = d.plan?.objectKey;
    await this.model.updateOne({ _id: d._id }, { $set: { plan: null, markers: [], zones } }).exec();
    if (key) await this.storage.delete(key);
    return this.get(user, siteId);
  }

  async openPlan(user: AuthUser, siteId: string) {
    const d = await this.visible(user, siteId);
    if (!d.plan) throw new NotFoundException('Pas de plan pour ce site');
    const { stream, size } = await this.storage.read(d.plan.objectKey);
    return { stream, size, mimeType: d.plan.objectKey.endsWith('.png') ? 'image/png' : 'image/jpeg', version: planVersion(d.plan.objectKey) };
  }

  async setLayout(user: AuthUser, siteId: string, dto: LayoutDto): Promise<SiteDetail> {
    const d = await this.editable(user, siteId);
    if (!d.plan) throw new BadRequestException('Ajoutez d’abord un plan');
    const spots = new Map(dto.zones.map((z) => [z.id, z]));
    const known = new Set((d.zones ?? []).filter((z) => !z.removed).map((z) => String(z._id)));
    if ([...spots.keys()].some((k) => !known.has(k))) throw new BadRequestException('Une zone du plan n’existe plus : rechargez la page');
    const zones = (d.zones ?? []).map((z) => ({ ...plainZone(z), x: spots.get(String(z._id))?.x ?? null, y: spots.get(String(z._id))?.y ?? null }));
    await this.model.updateOne({ _id: d._id }, { $set: { zones, markers: dto.markers.map((m) => ({ kind: m.kind, label: m.label ?? '', x: m.x, y: m.y })) } }).exec();
    return this.get(user, siteId);
  }

  // ---------- page du site ----------

  /** Tout ce qui se passe sur un site. Un inspecteur n'y voit que ses signalements, et ni la note ni les actions des autres. */
  async overview(user: AuthUser, siteId: string) {
    const d = await this.visible(user, siteId);
    const boss = SEE_ALL_ROLES.includes(user.role);
    const at = { siteId: id(siteId) }, now = new Date(), today = startOfDay(now);
    const [docs, permits, planned, users, emergency, weather, ppe, scores] = await Promise.all([
      this.incidents.find({ ...at, status: { $ne: IncidentStatus.Draft }, ...(boss ? {} : { reporterId: id(user.id) }) }).sort({ occurredAt: -1 }).exec(),
      this.permits.list(user, { state: 'open', siteId }),
      this.inspections.find({ ...at, status: InspectionStatus.Planned, ...(boss ? {} : { assigneeId: id(user.id) }) }).sort({ dueDate: 1 }).exec(),
      this.users.list(),
      this.emergencies.findOne({ ...at, active: true }).exec(),
      d.active === false ? null : this.weather.siteWeather(siteId).catch(() => null),
      boss ? this.ppe.overview(user, siteId) : null,
      boss ? this.scores(6, siteId) : null,
    ]);
    const open = docs.filter((x) => OPEN.includes(x.status));
    const acts = boss && docs.length ? await this.actions.find({ incidentId: { $in: docs.map((x) => x._id) }, status: ActionStatus.Open }).sort({ dueDate: 1 }).exec() : [];
    const names = await this.users.lookup([...acts.map((a) => String(a.assigneeId)), ...planned.map((i) => String(i.assigneeId))]);
    const byId = new Map(docs.map((x) => [String(x._id), x]));
    const team = users.filter((u) => isUsable(u) && userSiteIds(u).includes(siteId));
    const person = (u: (typeof users)[number]) => ({ id: String(u._id), fullName: u.fullName, role: u.role, photo: photoPath(u) });
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (ZONE_MONTHS - 1), 1));
    const recent = docs.filter((x) => x.occurredAt >= since);

    return {
      site: this.detail(d, user),
      emergencyId: emergency ? String(emergency._id) : null,
      weather: weather && { now: weather.now, today: weather.days[0] ?? null },
      incidents: {
        open: open.length, critical: open.filter((x) => x.severity === Severity.Critical).length, toValidate: open.filter((x) => x.status === IncidentStatus.Submitted).length,
        month: docs.filter((x) => monthKey(x.occurredAt) === monthKey(now)).length,
        items: open.slice(0, 6).map((x) => ({
          id: String(x._id), reference: x.reference, title: x.title, severity: x.severity, status: x.status, occurredAt: x.occurredAt, zoneName: this.sites.zoneName(x.zoneId), place: x.place,
        })),
      },
      actions: boss ? {
        open: acts.length, late: acts.filter((a) => a.dueDate < today).length,
        items: acts.slice(0, 6).map((a) => ({
          id: String(a._id), title: a.title, dueDate: a.dueDate, late: a.dueDate < today, assignee: names.get(String(a.assigneeId))?.fullName ?? null,
          incidentId: String(a.incidentId), reference: byId.get(String(a.incidentId))?.reference ?? '',
        })),
      } : null,
      permits: {
        active: permits.filter((p) => p.status === S.Active || p.status === S.Suspended).length, waiting: permits.filter((p) => p.waitingFor).length, overdue: permits.filter((p) => p.overdue).length,
        items: [...permits].sort((a, b) => +a.startAt - +b.startAt).slice(0, 6).map((p) => ({
          id: p.id, reference: p.reference, title: p.title, type: p.type, status: p.status, overdue: p.overdue, place: p.place, zoneName: p.zoneName, startAt: p.startAt, endAt: p.endAt,
        })),
      },
      inspections: {
        planned: planned.length, late: planned.filter((i) => i.dueDate < today).length,
        items: planned.slice(0, 5).map((i) => ({ id: String(i._id), title: i.title, dueDate: i.dueDate, late: i.dueDate < today, assignee: names.get(String(i.assigneeId))?.fullName ?? null })),
      },
      ppe: ppe && {
        low: ppe.stock.filter((l) => l.quantity <= l.min).map((l) => ({ id: l.id, item: l.item, size: l.size, quantity: l.quantity, min: l.min })),
        checksDue: ppe.units.filter((u) => u.state === 'due' || u.state === 'overdue').length, lines: ppe.stock.length,
      },
      people: { inCharge: team.filter((u) => u.role === Role.Supervisor || u.role === Role.HseManager).map(person), team: team.filter((u) => u.role === Role.Inspector).map(person) },
      score: scores?.[0] ?? null,
      /** Signalements par zone sur 12 mois ; sans zone : zoneId null. */
      byZone: boss ? this.byZone(d, recent) : [],
    };
  }

  private byZone(d: SiteDocument, docs: { zoneId?: Types.ObjectId | null; severity: Severity; status: IncidentStatus }[]) {
    const line = (zoneId: string | null, name: string | null, kind: ZoneKind | null) => ({ zoneId, name, kind, total: 0, open: 0, serious: 0 });
    const rows = new Map<string, ReturnType<typeof line>>();
    for (const z of d.zones ?? []) if (!z.removed) rows.set(String(z._id), line(String(z._id), z.name, z.kind));
    for (const x of docs) {
      const key = x.zoneId ? String(x.zoneId) : 'none';
      const r = rows.get(key) ?? line(x.zoneId ? key : null, this.sites.zoneName(x.zoneId), (d.zones ?? []).find((z) => String(z._id) === key)?.kind ?? null);
      r.total++;
      if (OPEN.includes(x.status)) r.open++;
      if (x.severity === Severity.Critical || x.severity === Severity.High) r.serious++;
      rows.set(key, r);
    }
    return [...rows.values()].sort((a, b) => Number(!a.zoneId) - Number(!b.zoneId) || b.total - a.total || (a.name ?? '').localeCompare(b.name ?? '', 'fr', { numeric: true }));
  }

  // ---------- note de sécurité ----------

  rules() {
    return SCORE_RULES;
  }

  /** Note de chaque site, mois par mois. Le mois en cours est provisoire. */
  async scores(months = 6, only?: string, now = new Date()): Promise<SiteScore[]> {
    const n = Math.min(Math.max(Math.trunc(months) || 6, 1), 12);
    const start = (k: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (n - 1) + k, 1));
    const at = only ? { siteId: id(only) } : { siteId: { $ne: null } };
    const sites = only ? [this.sites.toResponse(await this.sites.find(only))] : await this.sites.list();
    const [docs, inspections, permits] = await Promise.all([
      this.incidents.find({ ...at, status: { $ne: IncidentStatus.Draft } }).select('siteId severity type occurredAt').exec(),
      this.inspections.find(at).select('siteId dueDate completedAt spontaneous').exec(),
      this.permitDocs.find({ ...at, startedAt: { $gte: start(0) } }).select('siteId startedAt').exec(),
    ]);
    const acts = docs.length ? await this.actions.find({ incidentId: { $in: docs.map((d) => d._id) } }).select('incidentId dueDate completedAt').exec() : [];
    const siteOf = new Map(docs.map((d) => [String(d._id), String(d.siteId)]));

    return sites.map((s) => {
      const mine = <T extends { siteId?: unknown }>(l: T[]) => l.filter((x) => String(x.siteId) === s.id);
      const my = { docs: mine(docs), inspections: mine(inspections), permits: mine(permits), acts: acts.filter((a) => siteOf.get(String(a.incidentId)) === s.id) };
      const all = Array.from({ length: n }, (_, k) => {
        const from = start(k), end = start(k + 1), ended = end <= now, until = ended ? end : now;
        const inside = (d: Date | null | undefined) => !!d && d >= from && d < end;
        const month = my.docs.filter((d) => inside(d.occurredAt));
        const count = (sev: Severity) => month.filter((d) => d.severity === sev && d.type !== IncidentType.NearMiss).length;
        const due = my.inspections.filter((i) => !i.spontaneous && inside(i.dueDate) && passed(i.dueDate, until));
        const facts: MonthFacts = {
          critical: count(Severity.Critical), high: count(Severity.High), medium: count(Severity.Medium),
          minor: month.filter((d) => d.severity === Severity.Low || d.type === IncidentType.NearMiss).length,
          lateActions: my.acts.filter((a) => passed(a.dueDate, until) && !(a.completedAt && a.completedAt < until)).length,
          inspectionsDue: due.length, inspectionsOnTime: due.filter((i) => i.completedAt && !passed(i.dueDate, i.completedAt)).length,
          inspectionsDone: my.inspections.filter((i) => inside(i.completedAt)).length,
          permits: my.permits.filter((p) => inside(p.startedAt)).length, ended,
        };
        return { from, ...scoreMonth(facts) };
      });
      const { from: _, ...current } = all[n - 1];
      return {
        siteId: s.id, siteName: s.name, current,
        trend: all.map((m) => ({ month: monthKey(m.from), label: `${MONTHS_FR[m.from.getUTCMonth()]} ${String(m.from.getUTCFullYear()).slice(2)}`, score: m.score, level: m.level })),
      };
    });
  }
}

const planVersion = (key: string) => key.split('/').pop()!.slice(0, 8);
const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim();
const plainZone = (z: SiteZone) => ({ _id: z._id, name: z.name, kind: z.kind, x: z.x ?? null, y: z.y ?? null, removed: !!z.removed });
