import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { Counter } from '../common/counter.schema';
import { AuthUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { decidesOn } from '../common/site-scope';
import { IncidentStatus, SEE_ALL_ROLES, Severity } from '../incidents/incident.enums';
import { Incident } from '../incidents/incident.schema';
import { MEDIA_RULES, MediaKind, sniffImage } from '../incidents/media/media.types';
import { NotificationKind } from '../notifications/notification.schema';
import { NotificationsService, NotifyInput } from '../notifications/notifications.service';
import { SitesService } from '../sites/sites.service';
import { StorageService } from '../storage/storage.service';
import { UsersService } from '../users/users.service';
import { UserMap, userRef, UserRef } from '../users/users.lookup';
import { WorkRisk } from '../weather/weather.rules';
import { WeatherService } from '../weather/weather.service';
import {
  EARLY_START_MIN, GAS_MAX_AGE_MIN, gasLimits, GasLimits, gasProblems, incompatible, MAX_HOURS, PERMIT_RULES, PermitType, REMIND_BEFORE_MIN, ruleOf,
} from './permit.catalog';
import { CheckAnswerDto, ChecksDto, CloseDto, CreatePermitDto, GasTestDto, ListPermitsQuery, RescheduleDto } from './permit.dto';
import { Permit, PermitCheck, PermitDocument, PermitStatus as S } from './permit.schema';

/** Rôles qui peuvent demander un permis et diriger des travaux. */
export const WORK_ROLES = [Role.Inspector, Role.Supervisor, Role.HseManager];
/** Le permis occupe (ou va occuper) la zone. */
const LIVE = [S.Requested, S.HseReview, S.Approved, S.Active, S.Suspended];
const TERMINAL = [S.Closed, S.Rejected, S.Cancelled];
const MAX_PHOTOS = 6;
const MIN = 60_000;

const hour = (d: Date) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Tunis' });

export interface CheckView { key: string; text: string; critical: boolean; value: string; comment: string }
export interface PermitConflict { id: string; reference: string; type: PermitType; title: string; place: string; startAt: Date; endAt: Date; status: S; incompatible: boolean }

export interface PermitResponse {
  id: string;
  reference: string;
  type: PermitType;
  title: string;
  description: string;
  siteId: string;
  siteName: string | null;
  place: string;
  zoneId: string | null;
  zoneName: string | null;
  startAt: Date;
  endAt: Date;
  requester: UserRef | null;
  holder: UserRef | null;
  company: string;
  workers: string[];
  isolations: string;
  status: S;
  /** Travail commencé puis arrêté par l'heure de fin : la zone n'est pas encore rendue. */
  overdue: boolean;
  waitingFor: 'supervisor' | 'hse' | null;
  supervisor: UserRef | null;
  hse: UserRef | null;
  startedAt: Date | null;
  closedAt: Date | null;
  checks: CheckView[];
  closing: CheckView[];
  gasRequired: boolean;
  gasLimits: GasLimits;
  gasTests: { o2: number; lel: number; h2s: number; co: number; ok: boolean; problems: string[]; at: Date; by: UserRef | null }[];
  /** La dernière mesure permet de commencer ou de reprendre. */
  gasReady: boolean;
  events: { event: string; at: Date; by: UserRef | null; comment: string }[];
  photos: { id: string; stage: string; url: string }[];
  createdAt: Date;
  can: Record<'approve' | 'reject' | 'cancel' | 'gasTest' | 'start' | 'suspend' | 'resume' | 'handBack' | 'close' | 'photo' | 'reschedule', boolean>;
  /** Dangers météo prévus pendant ces travaux, le plus grave d'abord. */
  weather: WorkRisk[];
}

export interface PermitDetail extends PermitResponse {
  /** Autres permis au même endroit et au même moment. */
  conflicts: PermitConflict[];
  /** Incidents graves encore ouverts sur le site. */
  openIncidents: { id: string; reference: string; title: string; severity: string }[];
}

/** Permis de travail : demande, signatures, départ, suspension, restitution, clôture. */
@Injectable()
export class PermitsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PermitsService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @InjectModel(Permit.name) private readonly permits: Model<Permit>,
    @InjectModel(Counter.name) private readonly counters: Model<Counter>,
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    private readonly users: UsersService,
    private readonly sites: SitesService,
    private readonly notifications: NotificationsService,
    private readonly storage: StorageService,
    private readonly weather: WeatherService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    const tick = () => this.sweep().catch((e) => this.log.warn(`Fin de validité des permis : ${(e as Error).message}`));
    void tick();
    this.timer = setInterval(tick, MIN);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  types() {
    return {
      maxHours: MAX_HOURS, gasMaxAgeMinutes: GAS_MAX_AGE_MIN, earlyStartMinutes: EARLY_START_MIN,
      types: PERMIT_RULES.map((r) => ({ ...r, gasLimits: r.gasTest ? gasLimits(r.type) : null })),
    };
  }

  // ---------- demande ----------

  async create(user: AuthUser, dto: CreatePermitDto): Promise<PermitDetail> {
    if (dto.clientUuid) {
      const same = await this.permits.findOne({ clientUuid: dto.clientUuid, requesterId: new Types.ObjectId(user.id) }).exec();
      if (same) return this.detail(same, user);
    }
    const rule = ruleOf(dto.type);
    if (!(await this.sites.exists(dto.siteId))) throw new BadRequestException('Site inconnu ou désactivé');
    if (dto.zoneId && !(await this.sites.hasZone(dto.siteId, dto.zoneId))) throw new BadRequestException('Zone inconnue sur ce site');
    const now = new Date();
    const { startAt, endAt } = times(dto, now);
    const holderId = dto.holderId ?? user.id;
    const holder = await this.users.findById(holderId);
    if (!holder || holder.isActive === false || !WORK_ROLES.includes(holder.role)) throw new BadRequestException('Responsable des travaux inconnu, inactif ou non habilité');
    const workers = [...new Set(dto.workers.map((w) => w.trim()).filter(Boolean))];
    if (!workers.length) throw new BadRequestException('Indiquez au moins un intervenant');
    if (rule.isolation && !dto.isolations) throw new BadRequestException('Décrivez les consignations : vannes, disjoncteurs, cadenas');
    const extra = [...new Set((dto.extraChecks ?? []).map((t) => t.trim()).filter(Boolean))];

    const doc = await this.permits.create({
      reference: await this.nextReference(now.getFullYear()),
      type: dto.type, title: dto.title, description: dto.description ?? '', siteId: new Types.ObjectId(dto.siteId), place: dto.place, zoneId: dto.zoneId ? new Types.ObjectId(dto.zoneId) : null,
      startAt, endAt, requesterId: new Types.ObjectId(user.id), holderId: holder._id, company: dto.company ?? '', workers,
      isolations: dto.isolations ?? '', status: S.Requested,
      checks: [...rule.checks.map(blank), ...extra.map((text, i) => blank({ key: `extra_${i + 1}`, text, critical: true }))],
      closing: rule.closing.map(blank), gasTests: [], photos: [],
      events: [{ event: 'requested', at: now, by: new Types.ObjectId(user.id), comment: '' }],
      clientUuid: dto.clientUuid ?? null,
    });
    await this.notifications.notifySite(doc.siteId, {
      kind: NotificationKind.PermitToApprove, title: `Permis à valider : ${doc.title}`, body: this.where(doc), targetId: doc._id,
    }, user.id);
    return this.detail(doc, user);
  }

  // ---------- lecture ----------

  async list(user: AuthUser, q: ListPermitsQuery): Promise<PermitResponse[]> {
    const me = new Types.ObjectId(user.id);
    const and: FilterQuery<Permit>[] = [];
    const mine = [{ requesterId: me }, { holderId: me }];
    if (q.scope === 'mine') and.push({ $or: mine });
    else if (!SEE_ALL_ROLES.includes(user.role)) and.push({ $or: [...mine, { siteId: { $in: (user.siteIds ?? []).map((s) => new Types.ObjectId(s)) } }] });
    if (q.status) and.push({ status: q.status });
    else if (q.state === 'open') and.push({ $or: [{ status: { $in: [...LIVE, S.HandedBack] } }, { status: S.Expired, startedAt: { $ne: null } }] });
    else if (q.state === 'done') and.push({ $or: [{ status: { $in: TERMINAL } }, { status: S.Expired, startedAt: null }] });
    if (q.type) and.push({ type: q.type });
    if (q.siteId) and.push({ siteId: new Types.ObjectId(q.siteId) });
    const docs = await this.permits.find(and.length ? { $and: and } : {}).sort({ startAt: -1 }).limit(300).exec();
    const map = await this.people(docs);
    return docs.map((d) => this.toResponse(d, user, map));
  }

  async get(user: AuthUser, id: string): Promise<PermitDetail> {
    return this.detail(await this.findVisible(user, id), user);
  }

  async findVisible(user: AuthUser, id: string): Promise<PermitDocument> {
    const doc = isValidObjectId(id) ? await this.permits.findById(id).exec() : null;
    const near = doc && (this.isParty(doc, user) || (user.siteIds ?? []).includes(String(doc.siteId)));
    if (!doc || (!near && !SEE_ALL_ROLES.includes(user.role))) throw new NotFoundException('Permis introuvable');
    return doc;
  }

  // ---------- signatures ----------

  /** Première signature : le superviseur. Deuxième, pour les travaux les plus dangereux : le responsable HSE. */
  async approve(user: AuthUser, id: string, comment = ''): Promise<PermitDetail> {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).approve, doc, 'Vous ne pouvez pas signer ce permis : il faut un superviseur du site (ou le HSE), autre que le demandeur et le responsable des travaux.');
    if (doc.endAt <= new Date()) throw new BadRequestException('Les horaires de ce permis sont passés');
    const clash = (await this.conflicts(doc)).filter((c) => c.incompatible);
    if (clash.length && !comment) {
      throw new BadRequestException(`Travaux incompatibles en même temps sur ce site (${clash.map((c) => c.reference).join(', ')}). Écrivez comment ils sont coordonnés.`);
    }
    const second = doc.status === S.HseReview;
    const toHse = !second && ruleOf(doc.type).hseApproval;
    if (second) doc.hseId = new Types.ObjectId(user.id);
    else doc.supervisorId = new Types.ObjectId(user.id);
    doc.status = toHse ? S.HseReview : S.Approved;
    this.event(doc, second ? 'hse_signed' : 'supervisor_signed', user.id, comment);
    await this.save(doc);
    if (toHse) {
      await this.notifications.notifyRoles([Role.HseManager], {
        kind: NotificationKind.PermitToApprove, title: `Permis à signer (HSE) : ${doc.title}`, body: this.where(doc), targetId: doc._id,
      }, user.id);
    } else {
      await this.notifyParties(doc, { kind: NotificationKind.PermitApproved, title: `Permis accordé : ${doc.title}`, body: this.where(doc) }, user.id);
    }
    return this.detail(doc, user);
  }

  async reject(user: AuthUser, id: string, reason: string): Promise<PermitDetail> {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).reject, doc);
    doc.status = S.Rejected;
    this.event(doc, 'rejected', user.id, reason);
    await this.save(doc);
    await this.notifyParties(doc, { kind: NotificationKind.PermitRejected, title: `Permis refusé : ${doc.title}`, body: reason }, user.id);
    return this.detail(doc, user);
  }

  async cancel(user: AuthUser, id: string, comment = ''): Promise<PermitDetail> {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).cancel, doc, 'Un permis commencé ne s’annule pas : rendez-le.');
    doc.status = S.Cancelled;
    this.event(doc, 'cancelled', user.id, comment);
    await this.save(doc);
    await this.notifyParties(doc, { kind: NotificationKind.PermitRejected, title: `Permis annulé : ${doc.title}`, body: comment || this.where(doc) }, user.id);
    return this.detail(doc, user);
  }

  /**
   * Change les horaires d'un travail pas encore commencé. Le superviseur qui déplace valide le nouveau créneau ;
   * si le HSE avait signé un travail très dangereux, il le revoit.
   */
  async reschedule(user: AuthUser, id: string, dto: RescheduleDto): Promise<PermitDetail> {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).reschedule, doc, 'Un permis signé est déplacé par un superviseur du site ou le HSE, autre que le demandeur, avant le début des travaux.');
    const { startAt, endAt } = times(dto, new Date());
    if (+startAt === +doc.startAt && +endAt === +doc.endAt) throw new BadRequestException('Ces horaires sont déjà ceux du permis');
    const before = slot(doc.startAt, doc.endAt);
    const clash = (await this.conflicts(doc, { startAt, endAt })).filter((c) => c.incompatible);
    if (clash.length && !dto.comment) {
      throw new BadRequestException(`Travaux incompatibles à ce moment sur ce site (${clash.map((c) => c.reference).join(', ')}). Écrivez comment ils sont coordonnés.`);
    }
    Object.assign(doc, { startAt, endAt, remindedAt: null });
    const review = doc.status === S.Approved && ruleOf(doc.type).hseApproval && user.role !== Role.HseManager;
    if (review) {
      doc.status = S.HseReview;
      doc.hseId = null;
      doc.supervisorId = new Types.ObjectId(user.id);
    }
    this.event(doc, 'rescheduled', user.id, [`${before} → ${slot(startAt, endAt)}`, dto.comment].filter(Boolean).join(' · '));
    await this.save(doc);
    await this.notifyParties(doc, { kind: NotificationKind.PermitApproved, title: `Nouveaux horaires : ${doc.title}`, body: [slot(startAt, endAt), dto.comment].filter(Boolean).join(' · ') }, user.id);
    if (review) {
      await this.notifications.notifyRoles([Role.HseManager], {
        kind: NotificationKind.PermitToApprove, title: `Permis déplacé, à signer (HSE) : ${doc.title}`, body: this.where(doc), targetId: doc._id,
      }, user.id);
    }
    return this.detail(doc, user);
  }

  /** Permis demandés ou accordés, qui commencent avant `until` ou sont en cours : ceux que la météo peut arrêter. */
  async upcoming(now: Date, until: Date): Promise<PermitDocument[]> {
    return this.permits.find({ status: { $in: LIVE }, startAt: { $lte: until }, endAt: { $gt: now } }).exec();
  }

  // ---------- travaux ----------

  /** Une mesure hors limites arrête le travail tout de suite et prévient le superviseur et le HSE. */
  async addGasTest(user: AuthUser, id: string, g: GasTestDto): Promise<PermitDetail> {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).gasTest, doc);
    const problems = gasProblems(doc.type, g);
    const now = new Date();
    doc.gasTests.push({ o2: g.o2, lel: g.lel, h2s: g.h2s, co: g.co, ok: !problems.length, problems, at: now, by: new Types.ObjectId(user.id) });
    const stop = problems.length > 0 && doc.status === S.Active;
    this.event(doc, problems.length ? 'gas_bad' : 'gas_ok', user.id, problems.join(' ; '));
    if (stop) this.suspendNow(doc, null, `Mesure de gaz hors limites : ${problems.join(' ; ')}`);
    await this.save(doc);
    if (problems.length) {
      const n = {
        kind: NotificationKind.PermitSuspended, title: `${stop ? 'Travail arrêté' : 'Gaz hors limites'} : ${doc.title}`, body: problems.join(' ; '), targetId: doc._id,
      };
      await this.notifyParties(doc, n, user.id);
      await this.notifications.notifySite(doc.siteId, n, user.id);
      await this.notifications.notifyRoles([Role.HseManager], n, user.id);
    }
    return this.detail(doc, user);
  }

  /** Le responsable des travaux confirme chaque précaution sur place, puis le travail commence. */
  async start(user: AuthUser, id: string, dto: ChecksDto): Promise<PermitDetail> {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).start, doc, 'Seul le responsable des travaux commence un permis accordé.');
    const now = new Date();
    if (doc.endAt <= now) throw new BadRequestException('Les horaires de ce permis sont passés : demandez-en un nouveau.');
    if (now.getTime() < doc.startAt.getTime() - EARLY_START_MIN * MIN) throw new BadRequestException(`Trop tôt : ce permis commence à ${hour(doc.startAt)}.`);
    this.requireGas(doc, now);
    doc.checks = answer(doc.checks, dto.checks) as any;
    doc.status = S.Active;
    doc.startedAt = now;
    this.event(doc, 'started', user.id, dto.comment);
    await this.save(doc);
    await this.notifications.notifySite(doc.siteId, { kind: NotificationKind.PermitApproved, title: `Travail commencé : ${doc.title}`, body: this.where(doc), targetId: doc._id }, user.id);
    return this.detail(doc, user);
  }

  /** Toute personne du site peut arrêter un travail dangereux. */
  async suspend(user: AuthUser, id: string, reason: string): Promise<PermitDetail> {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).suspend, doc);
    this.suspendNow(doc, user.id, reason);
    await this.save(doc);
    const n = { kind: NotificationKind.PermitSuspended, title: `Travail arrêté : ${doc.title}`, body: reason, targetId: doc._id };
    await this.notifyParties(doc, n, user.id);
    await this.notifications.notifySite(doc.siteId, n, user.id);
    return this.detail(doc, user);
  }

  async resume(user: AuthUser, id: string, comment = ''): Promise<PermitDetail> {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).resume, doc, 'La reprise est décidée par un superviseur ou le responsable HSE, pas par le responsable des travaux.');
    const now = new Date();
    if (doc.endAt <= now) throw new BadRequestException('Les horaires de ce permis sont passés : il doit être rendu.');
    this.requireGas(doc, now, doc.suspendedAt);
    doc.status = S.Active;
    doc.suspendedAt = null;
    this.event(doc, 'resumed', user.id, comment);
    await this.save(doc);
    await this.notifyParties(doc, { kind: NotificationKind.PermitApproved, title: `Reprise autorisée : ${doc.title}`, body: comment || this.where(doc) }, user.id);
    return this.detail(doc, user);
  }

  /** Fin des travaux : le responsable rend la zone, le superviseur ira vérifier. */
  async handBack(user: AuthUser, id: string, dto: ChecksDto): Promise<PermitDetail> {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).handBack, doc, 'Seul le responsable des travaux rend un permis commencé.');
    doc.closing = answer(doc.closing, dto.checks) as any;
    doc.status = S.HandedBack;
    this.event(doc, 'handed_back', user.id, dto.comment);
    await this.save(doc);
    await this.notifications.notifySite(doc.siteId, { kind: NotificationKind.PermitToClose, title: `Zone à vérifier : ${doc.title}`, body: this.where(doc), targetId: doc._id }, user.id);
    return this.detail(doc, user);
  }

  async close(user: AuthUser, id: string, dto: CloseDto): Promise<PermitDetail> {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).close, doc, 'La clôture revient à un superviseur ou au responsable HSE, autre que le responsable des travaux.');
    if (!dto.accepted && !dto.comment) throw new BadRequestException('Expliquez ce qui reste à faire');
    if (dto.accepted) {
      doc.status = S.Closed;
      doc.closedAt = new Date();
    } else {
      // La zone n'est pas en état : le responsable y retourne, puis la rend de nouveau.
      doc.status = doc.endAt <= new Date() ? S.Expired : S.Suspended;
      doc.suspendedAt = new Date();
      doc.closing = doc.closing.map((c) => blank(c)) as any;
    }
    this.event(doc, dto.accepted ? 'closed' : 'hand_back_refused', user.id, dto.comment);
    await this.save(doc);
    await this.notifyParties(doc, {
      kind: dto.accepted ? NotificationKind.PermitClosed : NotificationKind.PermitSuspended,
      title: dto.accepted ? `Permis clos : ${doc.title}` : `Zone à remettre en état : ${doc.title}`, body: dto.comment ?? '',
    }, user.id);
    return this.detail(doc, user);
  }

  // ---------- photos ----------

  async addPhoto(user: AuthUser, id: string, stage: 'before' | 'after', file: { buffer?: Buffer } | undefined) {
    const doc = await this.findVisible(user, id);
    this.require(this.can(doc, user).photo, doc);
    if (!file?.buffer?.length) throw new BadRequestException('Aucune photo reçue (champ « file »)');
    if (doc.photos.length >= MAX_PHOTOS) throw new BadRequestException(`${MAX_PHOTOS} photos au maximum`);
    const mime = sniffImage(file.buffer);
    if (!mime) throw new BadRequestException("Le fichier n'est pas une image valide (JPEG, PNG ou WebP)");
    const photoId = new Types.ObjectId();
    const objectKey = `permits/${doc._id}/${photoId}-${randomUUID().slice(0, 8)}.${MEDIA_RULES[MediaKind.Photo].ext[mime]}`;
    await this.storage.put(objectKey, file.buffer);
    doc.photos.push({ _id: photoId, stage, objectKey, mimeType: mime, size: file.buffer.length, by: new Types.ObjectId(user.id), createdAt: new Date() });
    try {
      await this.save(doc);
    } catch (e) {
      await this.storage.delete(objectKey).catch(() => undefined);
      throw e;
    }
    return { id: String(photoId), stage, url: `/permits/${doc._id}/photos/${photoId}` };
  }

  async photo(user: AuthUser, id: string, photoId: string) {
    const doc = await this.findVisible(user, id);
    const p = doc.photos.find((x) => String(x._id) === photoId);
    if (!p) throw new NotFoundException('Photo introuvable');
    return { ...(await this.storage.read(p.objectKey)), mimeType: p.mimeType };
  }

  // ---------- fin de validité ----------

  /** Chaque minute : rappel avant la fin, puis arrêt des permis dont l'heure est passée. */
  async sweep(now = new Date()): Promise<{ reminded: number; expired: number }> {
    const soon = await this.permits.find({ status: { $in: [S.Active, S.Suspended] }, remindedAt: null, endAt: { $gt: now, $lte: new Date(now.getTime() + REMIND_BEFORE_MIN * MIN) } }).exec();
    let reminded = 0, expired = 0;
    for (const d of soon) {
      d.remindedAt = now;
      if (!(await this.trySave(d))) continue;
      reminded++;
      await this.notifyParties(d, { kind: NotificationKind.PermitExpiring, title: `Fin à ${hour(d.endAt)} : ${d.title}`, body: 'Terminez, puis rendez le permis.' });
    }
    for (const d of await this.permits.find({ status: { $in: LIVE }, endAt: { $lte: now } }).exec()) {
      const started = !!d.startedAt;
      d.status = S.Expired;
      this.event(d, started ? 'expired' : 'lapsed', null, '', now);
      if (!(await this.trySave(d))) continue;
      expired++;
      const n = {
        kind: NotificationKind.PermitExpired, targetId: d._id,
        title: started ? `Permis expiré, arrêtez le travail : ${d.title}` : `Permis non utilisé, expiré : ${d.title}`,
        body: started ? 'Mettez la zone en sécurité et rendez le permis.' : this.where(d),
      };
      await this.notifyParties(d, n);
      if (started) await this.notifications.notifySite(d.siteId, n);
    }
    return { reminded, expired };
  }

  // ---------- outils ----------

  private isParty(doc: PermitDocument, user: AuthUser) {
    return [doc.requesterId, doc.holderId].some((x) => String(x) === user.id);
  }

  can(doc: PermitDocument, user: AuthUser): PermitResponse['can'] {
    const s = doc.status;
    const holder = String(doc.holderId) === user.id;
    const party = this.isParty(doc, user);
    const boss = decidesOn(user, doc.siteId);
    // Séparation des rôles : personne ne signe son propre permis, et les deux signatures viennent de deux personnes.
    const signs = !party && ((s === S.Requested && boss) || (s === S.HseReview && user.role === Role.HseManager && String(doc.supervisorId) !== user.id));
    const started = !!doc.startedAt;
    return {
      approve: signs,
      reject: signs,
      cancel: [S.Requested, S.HseReview, S.Approved].includes(s) && (party || boss),
      gasTest: [S.Approved, S.Active, S.Suspended].includes(s) && (holder || boss),
      start: s === S.Approved && holder,
      suspend: s === S.Active && user.role !== Role.Viewer,
      resume: s === S.Suspended && started && boss && !holder,
      handBack: holder && ([S.Active, S.Suspended].includes(s) || (s === S.Expired && started)),
      close: s === S.HandedBack && boss && !holder,
      photo: holder && [S.Approved, S.Active, S.Suspended, S.Expired].includes(s),
      // Avant toute signature, le demandeur peut encore changer d'heure ; ensuite, il faut quelqu'un d'autre.
      reschedule: s === S.Requested ? party || boss : [S.HseReview, S.Approved].includes(s) && boss && !party,
    };
  }

  private require(ok: boolean, doc: PermitDocument, message = 'Cette action n’est pas possible pour vous sur ce permis.') {
    if (ok) return;
    if (TERMINAL.includes(doc.status)) throw new BadRequestException('Ce permis est terminé');
    throw new ForbiddenException(message);
  }

  private gasOk(doc: PermitDocument, now: Date, after?: Date | null) {
    const last = doc.gasTests.at(-1);
    return !!last?.ok && last.at.getTime() >= now.getTime() - GAS_MAX_AGE_MIN * MIN && (!after || last.at >= after);
  }

  /** `after` : la mesure doit être postérieure à la suspension. */
  private requireGas(doc: PermitDocument, now: Date, after?: Date | null) {
    if (!ruleOf(doc.type).gasTest || this.gasOk(doc, now, after)) return;
    const last = doc.gasTests.at(-1);
    if (last && !last.ok) throw new BadRequestException(`Mesure de gaz hors limites : ${last.problems.join(' ; ')}`);
    throw new BadRequestException(after ? 'Refaites une mesure de gaz avant de reprendre.' : `Une mesure de gaz de moins de ${GAS_MAX_AGE_MIN} minutes est obligatoire avant de commencer.`);
  }

  private suspendNow(doc: PermitDocument, by: string | null, reason: string) {
    doc.status = S.Suspended;
    doc.suspendedAt = new Date();
    this.event(doc, 'suspended', by, reason);
  }

  private event(doc: PermitDocument, event: string, by: string | null, comment = '', at = new Date()) {
    doc.events.push({ event, at, by: by ? new Types.ObjectId(by) : null, comment: comment ?? '' });
  }

  /** Deux personnes sur le même permis : la seconde est priée de recharger, rien n'est écrasé. */
  private async save(doc: PermitDocument) {
    try {
      await doc.save();
    } catch (e) {
      if ((e as Error).name === 'VersionError') throw new ConflictException('Ce permis vient de changer. Rechargez la page.');
      throw e;
    }
  }

  private async trySave(doc: PermitDocument) {
    return this.save(doc).then(() => true, (e) => {
      if (e instanceof ConflictException) return false; // relu à la prochaine minute
      throw e;
    });
  }

  private async nextReference(year: number) {
    const c = await this.counters.findOneAndUpdate({ _id: `permit-${year}` }, { $inc: { seq: 1 } }, { upsert: true, new: true }).exec();
    return `PT-${year}-${String(c!.seq).padStart(4, '0')}`;
  }

  private where(doc: PermitDocument) {
    return [doc.reference, this.sites.name(String(doc.siteId)), this.sites.zoneName(doc.zoneId), doc.place, `${hour(doc.startAt)} – ${hour(doc.endAt)}`].filter(Boolean).join(' · ');
  }

  private notifyParties(doc: PermitDocument, n: Omit<NotifyInput, 'targetId'>, except?: string) {
    return this.notifications.notify([doc.requesterId, doc.holderId], { ...n, targetId: doc._id }, except);
  }

  private async conflicts(doc: PermitDocument, at: { startAt: Date; endAt: Date } = doc): Promise<PermitConflict[]> {
    if (!LIVE.includes(doc.status)) return [];
    const docs = await this.permits.find({ _id: { $ne: doc._id }, siteId: doc.siteId, status: { $in: LIVE }, startAt: { $lt: at.endAt }, endAt: { $gt: at.startAt } }).sort({ startAt: 1 }).limit(20).exec();
    return docs.map((d) => ({
      id: String(d._id), reference: d.reference, type: d.type, title: d.title, place: d.place, startAt: d.startAt, endAt: d.endAt, status: d.status,
      incompatible: incompatible(doc.type, d.type),
    }));
  }

  private people(docs: PermitDocument[]) {
    return this.users.lookup(docs.flatMap((d) => [d.requesterId, d.holderId, d.supervisorId, d.hseId, ...d.events.map((e) => e.by), ...d.gasTests.map((g) => g.by)].filter(Boolean).map(String)));
  }

  private async detail(doc: PermitDocument, user: AuthUser): Promise<PermitDetail> {
    const open = LIVE.includes(doc.status)
      ? await this.incidents.find({
        siteId: doc.siteId, severity: { $in: [Severity.High, Severity.Critical] },
        status: { $in: [IncidentStatus.Submitted, IncidentStatus.Approved, IncidentStatus.ActionsInProgress, IncidentStatus.Verification] },
      }).sort({ occurredAt: -1 }).limit(5).exec()
      : [];
    return {
      ...this.toResponse(doc, user, await this.people([doc])),
      conflicts: await this.conflicts(doc),
      openIncidents: open.map((i) => ({ id: String(i._id), reference: i.reference, title: i.title, severity: i.severity })),
    };
  }

  private toResponse(d: PermitDocument, user: AuthUser, map: UserMap): PermitResponse {
    const rule = ruleOf(d.type);
    return {
      id: String(d._id), reference: d.reference, type: d.type, title: d.title, description: d.description ?? '',
      siteId: String(d.siteId), siteName: this.sites.name(String(d.siteId)), place: d.place, zoneId: d.zoneId ? String(d.zoneId) : null, zoneName: this.sites.zoneName(d.zoneId), startAt: d.startAt, endAt: d.endAt,
      requester: userRef(map, d.requesterId), holder: userRef(map, d.holderId), company: d.company ?? '', workers: [...d.workers],
      isolations: d.isolations ?? '', status: d.status, overdue: d.status === S.Expired && !!d.startedAt,
      waitingFor: d.status === S.Requested ? 'supervisor' : d.status === S.HseReview ? 'hse' : null,
      supervisor: userRef(map, d.supervisorId), hse: userRef(map, d.hseId), startedAt: d.startedAt ?? null, closedAt: d.closedAt ?? null,
      checks: d.checks.map(view), closing: d.closing.map(view), gasRequired: rule.gasTest, gasLimits: gasLimits(d.type),
      gasTests: d.gasTests.map((g) => ({ o2: g.o2, lel: g.lel, h2s: g.h2s, co: g.co, ok: g.ok, problems: [...g.problems], at: g.at, by: userRef(map, g.by) })),
      gasReady: !rule.gasTest || this.gasOk(d, new Date(), d.status === S.Suspended ? d.suspendedAt : null),
      events: d.events.map((e) => ({ event: e.event, at: e.at, by: userRef(map, e.by), comment: e.comment ?? '' })),
      photos: d.photos.map((p) => ({ id: String(p._id), stage: p.stage, url: `/permits/${d._id}/photos/${p._id}` })),
      createdAt: (d as unknown as { createdAt: Date }).createdAt,
      can: this.can(d, user),
      weather: LIVE.includes(d.status) ? this.weather.risks(d.type, String(d.siteId), new Date(Math.max(+d.startAt, Date.now())), d.endAt) : [],
    };
  }
}

const slot = (a: Date, b: Date) => `${a.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', timeZone: 'Africa/Tunis' })} ${hour(a)} – ${hour(b)}`;

function times(dto: { startAt: string; endAt: string }, now: Date) {
  const startAt = new Date(dto.startAt), endAt = new Date(dto.endAt);
  if (endAt <= startAt) throw new BadRequestException('L’heure de fin doit être après l’heure de début');
  if (endAt <= now) throw new BadRequestException('Ces horaires sont déjà passés');
  if (endAt.getTime() - startAt.getTime() > MAX_HOURS * 60 * MIN) {
    throw new BadRequestException(`Un permis dure ${MAX_HOURS} heures au plus. Pour plus longtemps, demandez-en un par poste.`);
  }
  return { startAt, endAt };
}

const blank = (c: { key: string; text: string; critical: boolean }): PermitCheck => ({ key: c.key, text: c.text, critical: c.critical, value: '', comment: '' });
const view = (c: PermitCheck): CheckView => ({ key: c.key, text: c.text, critical: c.critical, value: c.value ?? '', comment: c.comment ?? '' });

/** Chaque point doit avoir une réponse ; un point critique doit être fait, et « sans objet » s'explique. */
function answer(items: PermitCheck[], answers: CheckAnswerDto[]): PermitCheck[] {
  const by = new Map(answers.map((a) => [a.key, a]));
  const list = (l: PermitCheck[]) => l.map((c) => c.text).join(' ; ');
  const missing = items.filter((c) => !by.has(c.key));
  if (missing.length) throw new BadRequestException(`À confirmer : ${list(missing)}`);
  const critical = items.filter((c) => c.critical && by.get(c.key)!.value !== 'ok');
  if (critical.length) throw new BadRequestException(`Obligatoire : ${list(critical)}`);
  const silent = items.filter((c) => by.get(c.key)!.value === 'na' && !by.get(c.key)!.comment);
  if (silent.length) throw new BadRequestException(`Expliquez pourquoi c’est sans objet : ${list(silent)}`);
  return items.map((c) => ({ ...blank(c), value: by.get(c.key)!.value, comment: by.get(c.key)!.comment ?? '' }));
}
