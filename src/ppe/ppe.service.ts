import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { AuthUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { decidesOn } from '../common/site-scope';
import { IncidentStatus, IncidentType, SEE_ALL_ROLES } from '../incidents/incident.enums';
import { Incident } from '../incidents/incident.schema';
import { NotificationKind as K } from '../notifications/notification.schema';
import { NotificationsService, NotifyInput } from '../notifications/notifications.service';
import { SitesService } from '../sites/sites.service';
import { userRef, UserMap, UserRef } from '../users/users.lookup';
import { UsersService } from '../users/users.service';
import { missingPpe, PPE_ITEMS, PpeItem, PpeKey, ppeOf } from './ppe.catalog';
import { CheckUnitDto, CountDto, CreateUnitDto, GiveDto, ReceiveDto, RequestDto, ReturnDto } from './ppe.dto';
import {
  IssueReason, IssueStatus as S, MoveKind, PpeIssue, PpeIssueDocument, PpeMove, PpeStock, PpeStockDocument, PpeUnit, PpeUnitDocument,
} from './ppe.schema';

const DAY = 86_400_000;
const HOLDERS = [Role.Inspector, Role.Supervisor, Role.HseManager];
/** L'EPI est chez la personne. */
const WITH_HOLDER = [S.Given, S.Held];
/** Période d'observation de la consommation et des signalements. */
export const RATE_DAYS = 90;
export const SEEN_DAYS = 30;
/** La commande proposée couvre deux mois de consommation, plus le seuil. */
const ORDER_DAYS = 60;
export const RENEW_BEFORE_DAYS = 30;
export const CHECK_BEFORE_DAYS = 14;
const KEEP_MOVES = 300;

export interface StockLine {
  id: string; siteId: string; siteName: string | null; item: PpeKey; size: string; quantity: number; min: number; low: boolean;
  /** Pièces remises par mois, sur les trois derniers mois. */
  perMonth: number;
  /** Jours avant la rupture à ce rythme ; null sans consommation. */
  daysLeft: number | null;
  /** Quantité à commander ; 0 si le stock suffit. */
  toOrder: number;
}
export interface UnitLine {
  id: string; siteId: string; siteName: string | null; item: PpeKey; serial: string; state: 'ok' | 'due' | 'overdue' | 'out';
  nextCheckAt: Date | null; lastCheck: { at: Date; by: UserRef | null; ok: boolean; comment: string } | null; holderName: string | null;
}
export interface IssueLine {
  id: string; siteId: string; siteName: string | null; item: PpeKey; size: string; quantity: number; status: S; reason: IssueReason; note: string;
  holderId: string | null; holderName: string; unitId: string | null; serial: string; requestedAt: Date | null; givenAt: Date | null; givenBy: UserRef | null;
  receivedAt: Date | null; replaceAt: Date | null; due: boolean; endedAt: Date | null; endComment: string; replacesId: string | null;
}

const id = (v: unknown) => new Types.ObjectId(String(v));
const addMonths = (d: Date, n: number) => {
  const r = new Date(d);
  r.setMonth(r.getMonth() + n);
  // 31 août + 6 mois = 28 février, pas 3 mars.
  if (r.getDate() !== d.getDate()) r.setDate(0);
  return r;
};
export const ppeName = (item: PpeKey, size = '', serial = '') => [ppeOf(item).label, size && `taille ${size}`, serial && `n° ${serial}`].filter(Boolean).join(', ');

/** Consommation, jours restants et quantité à commander, à partir des remises récentes. */
export function forecast(s: Pick<PpeStock, 'quantity' | 'min' | 'moves'>, now = new Date()) {
  const from = now.getTime() - RATE_DAYS * DAY;
  const given = s.moves.filter((m) => m.kind === 'given' && m.at.getTime() >= from).reduce((n, m) => n - m.delta, 0);
  // Un suivi commencé il y a deux jours ne dit rien d'un rythme : la période compte pour 14 jours au moins.
  const first = Math.min(...s.moves.map((m) => m.at.getTime()), now.getTime());
  const days = Math.min(RATE_DAYS, Math.max(14, (now.getTime() - first) / DAY));
  const perDay = given / days;
  const low = s.quantity <= s.min;
  const daysLeft = perDay > 0 ? Math.floor(s.quantity / perDay) : null;
  const short = low || (daysLeft !== null && daysLeft < 30);
  const toOrder = short ? Math.max(low && !s.min ? 1 : 0, Math.max(Math.ceil(perDay * ORDER_DAYS), s.min) + s.min - s.quantity) : 0;
  return { low, perMonth: Math.round(perDay * 300) / 10, daysLeft, toOrder };
}

/** EPI : stock par site, demandes, remises, contrôles et renouvellements. */
@Injectable()
export class PpeService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PpeService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @InjectModel(PpeStock.name) private readonly stock: Model<PpeStock>,
    @InjectModel(PpeUnit.name) private readonly units: Model<PpeUnit>,
    @InjectModel(PpeIssue.name) private readonly issues: Model<PpeIssue>,
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    private readonly users: UsersService,
    private readonly sites: SitesService,
    private readonly notifications: NotificationsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    const tick = () => this.sweep().catch((e) => this.log.warn(`Rappels EPI : ${(e as Error).message}`));
    void tick();
    this.timer = setInterval(tick, 3_600_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  catalog() {
    return { items: PPE_ITEMS, renewBeforeDays: RENEW_BEFORE_DAYS };
  }

  // ---------- lecture ----------

  /** Ce que la personne voit : tout (superviseur, HSE, administrateur, direction), sinon ses sites. */
  private scope(user: AuthUser, siteId?: string): FilterQuery<any> {
    if (siteId) {
      if (!SEE_ALL_ROLES.includes(user.role) && !(user.siteIds ?? []).includes(siteId)) throw new ForbiddenException('Ce site n’est pas le vôtre');
      return { siteId: id(siteId) };
    }
    return SEE_ALL_ROLES.includes(user.role) ? {} : { siteId: { $in: (user.siteIds ?? []).map(id) } };
  }

  async overview(user: AuthUser, siteId?: string) {
    const where = this.scope(user, siteId);
    const now = new Date();
    const people = SEE_ALL_ROLES.includes(user.role) ? {} : { holderId: id(user.id) };
    const [stock, units, issues, seen] = await Promise.all([
      this.stock.find(where).limit(1000).exec(),
      this.units.find(where).sort({ nextCheckAt: 1 }).limit(500).exec(),
      this.issues.find({ ...where, ...people, status: { $in: [S.Requested, ...WITH_HOLDER] } }).sort({ createdAt: -1 }).limit(500).exec(),
      this.seenMissing(where, now),
    ]);
    const map = await this.people(issues, units);
    const lines = stock.map((s) => this.stockLine(s, now));
    const rank = new Map(PPE_ITEMS.map((p, i) => [p.key, i]));
    lines.sort((a, b) => rank.get(a.item)! - rank.get(b.item)! || a.size.localeCompare(b.size, 'fr', { numeric: true }) || (a.siteName ?? '').localeCompare(b.siteName ?? ''));
    return {
      stock: lines,
      units: units.map((u) => this.unitLine(u, map, issues, now)),
      issues: issues.map((i) => this.issueLine(i, map, now)),
      missing: seen.map((m) => ({ ...m, siteName: this.sites.name(m.siteId), inStock: this.available(m, stock, units, now) })),
    };
  }

  /** Mes EPI et mes demandes. */
  async mine(user: AuthUser) {
    const docs = await this.issues.find({ holderId: id(user.id) }).sort({ createdAt: -1 }).limit(100).exec();
    const map = await this.people(docs, []);
    return docs.map((d) => this.issueLine(d, map, new Date()));
  }

  async stockDetail(user: AuthUser, stockId: string) {
    const doc = await this.findIn(this.stock, stockId, user, 'Article introuvable');
    const ids = new Set(doc.moves.map((m) => m.by).filter(Boolean).map(String));
    const map = await this.users.lookup(ids);
    // Quantité après chaque mouvement, recalculée depuis la quantité actuelle.
    let after = doc.quantity;
    const history = [...doc.moves].reverse().map((m) => {
      const line = { kind: m.kind, delta: m.delta, after, at: m.at, by: userRef(map, m.by), who: m.who, comment: m.comment };
      after -= m.delta;
      return line;
    });
    return { ...this.stockLine(doc, new Date()), history };
  }

  /** Lignes à commander, pour l'export Excel. */
  async toOrder(user: AuthUser, siteId?: string) {
    return (await this.overview(user, siteId)).stock.filter((l) => l.toOrder > 0);
  }

  /** Signalements « EPI manquant » récents, par EPI et par site : ce que le terrain dit du stock. */
  private async seenMissing(where: FilterQuery<any>, now: Date) {
    const docs = await this.incidents.find({
      ...where, type: IncidentType.Ppe, status: { $ne: IncidentStatus.Draft }, occurredAt: { $gte: new Date(now.getTime() - SEEN_DAYS * DAY) },
    }).limit(500).exec();
    const count = new Map<string, { siteId: string; item: PpeKey; reports: number }>();
    for (const d of docs) {
      if (!d.siteId) continue;
      const labels = (d.aiDraft?.detections ?? []).map((x) => x.label);
      for (const item of missingPpe(d.title, d.description ?? '', labels)) {
        const key = `${d.siteId}-${item}`;
        const line = count.get(key) ?? { siteId: String(d.siteId), item, reports: 0 };
        line.reports++;
        count.set(key, line);
      }
    }
    return [...count.values()].sort((a, b) => b.reports - a.reports);
  }

  private available(m: { siteId: string; item: PpeKey }, stock: PpeStockDocument[], units: PpeUnitDocument[], now: Date) {
    return ppeOf(m.item).tracked
      ? units.filter((u) => u.item === m.item && String(u.siteId) === m.siteId && !u.issueId && this.usable(u, now)).length
      : stock.filter((s) => s.item === m.item && String(s.siteId) === m.siteId).reduce((n, s) => n + s.quantity, 0);
  }

  // ---------- stock ----------

  async receive(user: AuthUser, dto: ReceiveDto) {
    const item = this.bulk(dto.item);
    const size = this.size(item, dto.size);
    this.requireBoss(user, dto.siteId);
    if (!(await this.sites.exists(dto.siteId))) throw new BadRequestException('Site inconnu ou désactivé');
    return this.stockLine(await this.add(dto.siteId, item.key, size, dto.quantity, this.move('received', dto.quantity, user, '', dto.comment)), new Date());
  }

  /** Inventaire : la quantité comptée remplace celle de l'application, l'écart reste écrit. */
  async count(user: AuthUser, stockId: string, dto: CountDto) {
    const doc = await this.findIn(this.stock, stockId, user, 'Article introuvable');
    this.requireBoss(user, doc.siteId);
    const next = await this.stock.findOneAndUpdate(
      { _id: doc._id, quantity: doc.quantity },
      { $set: { quantity: dto.quantity }, $push: this.move('counted', dto.quantity - doc.quantity, user, '', dto.comment) },
      { new: true },
    ).exec();
    if (!next) throw new ConflictException('Le stock vient de changer. Recomptez, puis recommencez.');
    await this.alertIfLow(next, dto.quantity - doc.quantity);
    return this.stockLine(next, new Date());
  }

  async setMin(user: AuthUser, stockId: string, min: number) {
    const doc = await this.findIn(this.stock, stockId, user, 'Article introuvable');
    this.requireBoss(user, doc.siteId);
    const next = await this.stock.findOneAndUpdate({ _id: doc._id }, { $set: { min } }, { new: true }).exec();
    return this.stockLine(next!, new Date());
  }

  // ---------- demandes ----------

  async request(user: AuthUser, dto: RequestDto) {
    if (dto.clientUuid) {
      const same = await this.issues.findOne({ clientUuid: dto.clientUuid, holderId: id(user.id) }).exec();
      if (same) return this.line(same);
    }
    const item = ppeOf(dto.item);
    const size = this.size(item, dto.size);
    if (!(await this.sites.exists(dto.siteId))) throw new BadRequestException('Site inconnu ou désactivé');
    let replaces: PpeIssueDocument | null = null;
    if (dto.replacesId) {
      replaces = await this.issues.findOne({ _id: id(dto.replacesId), holderId: id(user.id), status: { $in: WITH_HOLDER } }).exec();
      if (!replaces || replaces.item !== item.key) throw new BadRequestException('Cet EPI n’est plus à votre nom');
    }
    if (await this.issues.findOne({ holderId: id(user.id), item: item.key, size, status: S.Requested }).exec()) {
      throw new ConflictException('Vous avez déjà demandé cet EPI. Le superviseur va répondre.');
    }
    const me = await this.users.findById(user.id);
    const doc = await this.issues.create({
      siteId: id(dto.siteId), item: item.key, size, quantity: item.tracked ? 1 : dto.quantity ?? 1, status: S.Requested, reason: dto.reason, note: dto.note ?? '',
      holderId: id(user.id), holderName: me?.fullName ?? '', requestedAt: new Date(), replacesId: replaces?._id ?? null, clientUuid: dto.clientUuid ?? null,
    });
    const n: NotifyInput = {
      kind: K.PpeRequested, title: `EPI demandé : ${ppeName(doc.item, doc.size)}`, body: [doc.holderName, this.sites.name(String(doc.siteId)), doc.note].filter(Boolean).join(' · '), targetId: doc._id,
    };
    await this.notifications.notifySite(doc.siteId, n, user.id);
    if (user.role !== Role.Inspector) await this.notifications.notifyRoles([Role.HseManager], n, user.id);
    return this.line(doc);
  }

  async refuse(user: AuthUser, issueId: string, reason: string) {
    const doc = await this.findIssue(issueId);
    this.requireBoss(user, doc.siteId);
    const next = await this.move1(doc, [S.Requested], { status: S.Refused, endedAt: new Date(), endComment: reason });
    await this.notifications.notify([doc.holderId], { kind: K.PpeRefused, title: `Demande refusée : ${ppeName(doc.item, doc.size)}`, body: reason, targetId: doc._id }, user.id);
    return this.line(next);
  }

  async cancel(user: AuthUser, issueId: string) {
    const doc = await this.findIssue(issueId);
    if (String(doc.holderId) !== user.id) throw new ForbiddenException('Seule la personne qui a demandé peut annuler');
    return this.line(await this.move1(doc, [S.Requested], { status: S.Cancelled, endedAt: new Date() }));
  }

  // ---------- remise ----------

  /**
   * Remettre un EPI, pour répondre à une demande ou directement. Le stock est retiré en une seule opération : deux superviseurs
   * ne peuvent pas donner la même dernière paire. Si l'enregistrement échoue ensuite, le stock est rendu.
   */
  async give(user: AuthUser, dto: GiveDto) {
    if (dto.clientUuid) {
      const same = await this.issues.findOne({ clientUuid: dto.clientUuid }).exec();
      if (same) return this.line(same);
    }
    const ask = dto.requestId ? await this.findIssue(dto.requestId) : null;
    const key = ask?.item ?? dto.item;
    const siteId = ask ? String(ask.siteId) : dto.siteId;
    if (!key || !siteId) throw new BadRequestException('Indiquez l’EPI et le site');
    this.requireBoss(user, siteId);
    const item = ppeOf(key);
    // La personne a pu demander une taille épuisée : le superviseur peut en remettre une autre.
    const size = this.size(item, dto.size ?? ask?.size);
    const quantity = item.tracked ? 1 : dto.quantity ?? ask?.quantity ?? 1;
    const holder = ask ? { id: ask.holderId, name: ask.holderName } : await this.recipient(dto);
    const now = new Date();
    if (dto.replaceAt && new Date(dto.replaceAt) <= now) throw new BadRequestException('La date de remplacement doit être dans le futur');
    const issueId = ask?._id ?? new Types.ObjectId();
    const given = {
      size, quantity, status: holder.id ? S.Given : S.Held, givenAt: now, givenBy: id(user.id), receivedAt: holder.id ? null : now,
      replaceAt: dto.replaceAt ? new Date(dto.replaceAt) : item.renewMonths ? addMonths(now, item.renewMonths) : null,
    };

    // La demande d'abord : si quelqu'un vient d'y répondre, rien ne sort du stock.
    if (ask) await this.move1(ask, [S.Requested], given);
    let serial = '';
    let doc: PpeIssueDocument;
    try {
      serial = item.tracked ? await this.takeUnit(dto.unitId, siteId, item, issueId, now) : await this.takeStock(user, siteId, item, size, quantity, holder.name);
    } catch (e) {
      if (ask) await this.issues.findOneAndUpdate({ _id: ask._id }, { $set: { status: S.Requested, size: ask.size, quantity: ask.quantity, givenAt: null, givenBy: null, replaceAt: null } }).exec();
      throw e;
    }
    const unit = item.tracked ? { unitId: id(dto.unitId), serial } : {};
    try {
      doc = ask
        ? (await this.issues.findOneAndUpdate({ _id: ask._id }, { $set: { ...given, ...unit } }, { new: true }).exec())!
        : await this.issues.create({ _id: issueId, siteId: id(siteId), item: key, holderId: holder.id, holderName: holder.name, clientUuid: dto.clientUuid ?? null, ...given, ...unit } as any);
    } catch (e) {
      if (item.tracked) await this.units.findOneAndUpdate({ _id: id(dto.unitId), issueId }, { $set: { issueId: null } }).exec();
      else await this.putBack(user, siteId, key, size, quantity, holder.name, 'Remise non enregistrée');
      throw e;
    }
    // L'ancien EPI remplacé sort du nom de la personne.
    if (ask?.replacesId) await this.end(await this.findIssue(String(ask.replacesId)), ask.reason === 'lost' ? S.Lost : S.Worn, `Remplacé : ${ask.note || 'demande de la personne'}`).catch(() => undefined);
    await this.notifications.notify([holder.id], {
      kind: K.PpeGiven, title: `EPI remis : ${ppeName(key, size, serial)}`, body: 'Confirmez que vous l’avez reçu.', targetId: doc._id,
    }, user.id);
    return this.line(doc);
  }

  /** La personne confirme qu'elle a l'EPI en main. */
  async confirm(user: AuthUser, issueId: string) {
    const doc = await this.findIssue(issueId);
    if (String(doc.holderId) !== user.id) throw new ForbiddenException('Seule la personne qui a reçu l’EPI confirme');
    return this.line(await this.move1(doc, [S.Given], { status: S.Held, receivedAt: new Date() }));
  }

  /** L'EPI est rendu en bon état, usé ou perdu. En bon état et réutilisable, il retourne au stock. */
  async giveBack(user: AuthUser, issueId: string, dto: ReturnDto) {
    const doc = await this.findIssue(issueId);
    this.requireBoss(user, doc.siteId);
    if (dto.state === 'good' && !ppeOf(doc.item).reusable) throw new BadRequestException('Cet EPI ne se redonne pas : enregistrez-le comme usé');
    if (dto.state !== 'good' && !dto.comment) throw new BadRequestException('Dites ce qui s’est passé');
    const status = { good: S.Returned, worn: S.Worn, lost: S.Lost }[dto.state] as S.Returned | S.Worn | S.Lost;
    const next = await this.end(doc, status, dto.comment ?? '');
    if (dto.state === 'good' && !doc.unitId) await this.putBack(user, String(doc.siteId), doc.item, doc.size, doc.quantity, doc.holderName, dto.comment ?? '');
    return this.line(next);
  }

  /** Fin de la remise ; une pièce suivie est libérée si elle est bonne, sinon mise hors service. */
  private async end(doc: PpeIssueDocument, status: S.Returned | S.Worn | S.Lost, comment: string) {
    const next = await this.move1(doc, WITH_HOLDER, { status, endedAt: new Date(), endComment: comment });
    if (doc.unitId) {
      const set = status === S.Returned ? { issueId: null } : { issueId: null, out: true, nextCheckAt: null };
      await this.units.findOneAndUpdate({ _id: doc.unitId, issueId: doc._id }, { $set: set }).exec();
    }
    return next;
  }

  private async recipient(dto: GiveDto): Promise<{ id: Types.ObjectId | null; name: string }> {
    if (!dto.holderId) {
      if (!dto.holderName) throw new BadRequestException('À qui remettez-vous l’EPI ?');
      return { id: null, name: dto.holderName };
    }
    const u = await this.users.findById(dto.holderId);
    if (!u || u.isActive === false || !HOLDERS.includes(u.role)) throw new BadRequestException('Personne inconnue ou inactive');
    return { id: u._id as Types.ObjectId, name: u.fullName };
  }

  private async takeStock(user: AuthUser, siteId: string, item: PpeItem, size: string, quantity: number, who: string) {
    const where = { siteId: id(siteId), item: item.key, size };
    const doc = await this.stock.findOneAndUpdate(
      { ...where, quantity: { $gte: quantity } }, { $inc: { quantity: -quantity }, $push: this.move('given', -quantity, user, who) }, { new: true },
    ).exec();
    if (!doc) {
      const left = (await this.stock.findOne(where).exec())?.quantity ?? 0;
      throw new BadRequestException(`Stock insuffisant : ${ppeName(item.key, size)}, il en reste ${left}.`);
    }
    await this.alertIfLow(doc, -quantity);
    return '';
  }

  private async takeUnit(unitId: string | undefined, siteId: string, item: PpeItem, issueId: Types.ObjectId, now: Date) {
    if (!unitId) throw new BadRequestException('Choisissez la pièce à remettre (numéro de série)');
    const where = { _id: id(unitId), siteId: id(siteId), item: item.key };
    const doc = await this.units.findOneAndUpdate({ ...where, issueId: null, out: false, nextCheckAt: { $gt: now } }, { $set: { issueId } }, { new: true }).exec();
    if (doc) return doc.serial;
    const unit = await this.units.findOne(where).exec();
    if (!unit) throw new BadRequestException('Cette pièce n’est pas dans le stock de ce site');
    if (unit.issueId) throw new ConflictException(`N° ${unit.serial} est déjà chez quelqu’un`);
    throw new BadRequestException(unit.out ? `N° ${unit.serial} est hors service` : `N° ${unit.serial} doit être contrôlé avant d’être remis`);
  }

  private putBack(user: AuthUser, siteId: string, item: PpeKey, size: string, quantity: number, who: string, comment: string) {
    return this.add(siteId, item, size, quantity, this.move('returned', quantity, user, who, comment));
  }

  /** Ajoute au stock ; l'article est créé au premier ajout. */
  private async add(siteId: string, item: PpeKey, size: string, quantity: number, $push: Record<string, any>, retry = true): Promise<PpeStockDocument> {
    try {
      return (await this.stock.findOneAndUpdate(
        { siteId: id(siteId), item, size }, { $inc: { quantity }, $push, $setOnInsert: { min: 0 } }, { upsert: true, new: true },
      ).exec())!;
    } catch (e) {
      // Deux premiers ajouts au même instant : le second retrouve l'article créé par le premier.
      if (retry && (e as { code?: number }).code === 11000) return this.add(siteId, item, size, quantity, $push, false);
      throw e;
    }
  }

  /** Alerte une seule fois, au passage du seuil. */
  private async alertIfLow(doc: PpeStockDocument, delta: number) {
    if (delta >= 0 || doc.quantity > doc.min || doc.quantity - delta <= doc.min) return;
    const n: NotifyInput = {
      kind: K.PpeLowStock, title: `Stock bas : ${ppeName(doc.item, doc.size)}`,
      body: `${this.sites.name(String(doc.siteId)) ?? 'Site'} · il en reste ${doc.quantity}, à commander : ${forecast(doc).toOrder}`, targetId: doc._id,
    };
    await this.notifications.notifySite(doc.siteId, n);
    await this.notifications.notifyRoles([Role.HseManager], n);
  }

  // ---------- équipements contrôlés ----------

  async createUnit(user: AuthUser, dto: CreateUnitDto) {
    const item = ppeOf(dto.item);
    if (!item.tracked) throw new BadRequestException('Cet EPI se compte en quantité, sans numéro de série');
    this.requireBoss(user, dto.siteId);
    if (!(await this.sites.exists(dto.siteId))) throw new BadRequestException('Site inconnu ou désactivé');
    const now = new Date();
    const last = dto.lastCheckAt ? new Date(dto.lastCheckAt) : null;
    if (last && last > now) throw new BadRequestException('Le dernier contrôle ne peut pas être dans le futur');
    if (await this.units.findOne({ item: item.key, serial: dto.serial }).exec()) throw new ConflictException('Ce numéro de série existe déjà');
    const doc = await this.units.create({
      siteId: id(dto.siteId), item: item.key, serial: dto.serial, out: false, issueId: null, reminded: 0,
      nextCheckAt: last ? addMonths(last, item.checkMonths!) : now, checks: last ? [{ at: last, by: id(user.id), ok: true, comment: 'Contrôle déclaré à l’enregistrement' }] : [],
    });
    return this.unitLine(doc, await this.people([], [doc]), [], now);
  }

  /** Contrôle périodique. Un équipement refusé sort du service, et la personne qui le porte est prévenue tout de suite. */
  async checkUnit(user: AuthUser, unitId: string, dto: CheckUnitDto) {
    const doc = await this.findIn(this.units, unitId, user, 'Équipement introuvable');
    this.requireBoss(user, doc.siteId);
    if (!dto.ok && !dto.comment) throw new BadRequestException('Décrivez le défaut');
    const now = new Date();
    const next = await this.units.findOneAndUpdate({ _id: doc._id }, {
      $set: { out: !dto.ok, nextCheckAt: dto.ok ? addMonths(now, ppeOf(doc.item).checkMonths!) : null, reminded: 0 },
      $push: { checks: { $each: [{ at: now, by: id(user.id), ok: dto.ok, comment: dto.comment ?? '' }], $slice: -50 } },
    }, { new: true }).exec();
    const held = next!.issueId ? await this.issues.findOne({ _id: next!.issueId }).exec() : null;
    if (!dto.ok && held) await this.unsafe(held, `Contrôle refusé : ${dto.comment}`);
    return this.unitLine(next!, await this.people([], [next!]), held ? [held] : [], now);
  }

  private unsafe(issue: PpeIssueDocument, body: string) {
    return this.notifications.notify([issue.holderId], { kind: K.PpeUnsafe, title: `N’utilisez plus : ${ppeName(issue.item, issue.size, issue.serial)}`, body, targetId: issue._id });
  }

  // ---------- rappels ----------

  /** Chaque heure : remplacements proches, contrôles à faire, contrôles dépassés. Chaque rappel part une fois. */
  async sweep(now = new Date()) {
    const count = { renewals: 0, checks: 0, overdue: 0 };
    const soon = await this.issues.find({ status: { $in: WITH_HOLDER }, remindedAt: null, replaceAt: { $lte: new Date(now.getTime() + RENEW_BEFORE_DAYS * DAY) } }).limit(200).exec();
    for (const i of soon) {
      await this.issues.findOneAndUpdate({ _id: i._id }, { $set: { remindedAt: now } }).exec();
      const n: NotifyInput = { kind: K.PpeRenewal, title: `À remplacer : ${ppeName(i.item, i.size, i.serial)}`, body: `${i.holderName} · avant le ${i.replaceAt!.toLocaleDateString('fr-FR')}`, targetId: i._id };
      await this.notifications.notify([i.holderId], n);
      await this.notifications.notifySite(i.siteId, n, i.holderId ? String(i.holderId) : undefined);
      count.renewals++;
    }
    for (const u of await this.units.find({ out: false, reminded: { $lt: 2 }, nextCheckAt: { $lte: new Date(now.getTime() + CHECK_BEFORE_DAYS * DAY) } }).limit(200).exec()) {
      const late = u.nextCheckAt! <= now;
      if (!late && u.reminded === 1) continue;
      await this.units.findOneAndUpdate({ _id: u._id }, { $set: { reminded: late ? 2 : 1 } }).exec();
      const name = ppeName(u.item, '', u.serial);
      await this.notifications.notifySite(u.siteId, {
        kind: K.PpeCheckDue, title: late ? `Contrôle dépassé : ${name}` : `Contrôle à faire : ${name}`, targetId: u._id,
        body: `${this.sites.name(String(u.siteId)) ?? 'Site'} · avant le ${u.nextCheckAt!.toLocaleDateString('fr-FR')}`,
      });
      const held = late && u.issueId ? await this.issues.findOne({ _id: u.issueId }).exec() : null;
      if (held) await this.unsafe(held, 'Son contrôle périodique est dépassé. Rapportez-le au superviseur.');
      late ? count.overdue++ : count.checks++;
    }
    return count;
  }

  // ---------- outils ----------

  private bulk(key: PpeKey): PpeItem {
    const item = ppeOf(key);
    if (item.tracked) throw new BadRequestException('Cet équipement s’enregistre pièce par pièce, avec son numéro de série');
    return item;
  }

  private size(item: PpeItem, size = '') {
    if (!item.sizes.length || item.tracked) return '';
    if (!item.sizes.includes(size)) throw new BadRequestException(`Choisissez une taille : ${item.sizes.join(', ')}`);
    return size;
  }

  private requireBoss(user: AuthUser, siteId: unknown) {
    if (!decidesOn(user, siteId)) throw new ForbiddenException('Le stock est géré par un superviseur du site ou le responsable HSE');
  }

  private move(kind: MoveKind, delta: number, user: AuthUser, who = '', comment = ''): Record<string, any> {
    const m: PpeMove = { kind, delta, at: new Date(), by: id(user.id), who, comment };
    return { moves: { $each: [m], $slice: -KEEP_MOVES } };
  }

  private async findIn<T extends { siteId: Types.ObjectId }>(model: Model<T>, docId: string, user: AuthUser, message: string) {
    const doc = isValidObjectId(docId) ? await model.findById(docId).exec() : null;
    if (!doc || (!SEE_ALL_ROLES.includes(user.role) && !(user.siteIds ?? []).includes(String(doc.siteId)))) throw new NotFoundException(message);
    return doc;
  }

  private async findIssue(issueId: string) {
    const doc = isValidObjectId(issueId) ? await this.issues.findById(issueId).exec() : null;
    if (!doc) throw new NotFoundException('Demande ou remise introuvable');
    return doc;
  }

  /** Change l'état seulement s'il est encore celui attendu : deux personnes ne traitent pas la même demande. */
  private async move1(doc: PpeIssueDocument, from: S[], set: Partial<PpeIssue>) {
    const next = await this.issues.findOneAndUpdate({ _id: doc._id, status: { $in: from } }, { $set: set }, { new: true }).exec();
    if (!next) throw new ConflictException('Cette demande a déjà été traitée. Rechargez la page.');
    return next;
  }

  private usable(u: PpeUnitDocument, now: Date) {
    return !u.out && !!u.nextCheckAt && u.nextCheckAt > now;
  }

  private people(issues: PpeIssueDocument[], units: PpeUnitDocument[]): Promise<UserMap> {
    const ids = new Set<string>();
    for (const i of issues) if (i.givenBy) ids.add(String(i.givenBy));
    for (const u of units) for (const c of u.checks.slice(-1)) ids.add(String(c.by));
    return this.users.lookup(ids);
  }

  private async line(doc: PpeIssueDocument) {
    return this.issueLine(doc, await this.people([doc], []), new Date());
  }

  private stockLine(s: PpeStockDocument, now: Date): StockLine {
    return {
      id: String(s._id), siteId: String(s.siteId), siteName: this.sites.name(String(s.siteId)), item: s.item, size: s.size, quantity: s.quantity, min: s.min, ...forecast(s, now),
    };
  }

  private unitLine(u: PpeUnitDocument, map: UserMap, issues: PpeIssueDocument[], now: Date): UnitLine {
    const last = u.checks.at(-1);
    const left = u.nextCheckAt ? u.nextCheckAt.getTime() - now.getTime() : 0;
    return {
      id: String(u._id), siteId: String(u.siteId), siteName: this.sites.name(String(u.siteId)), item: u.item, serial: u.serial,
      state: u.out ? 'out' : left <= 0 ? 'overdue' : left <= CHECK_BEFORE_DAYS * DAY ? 'due' : 'ok', nextCheckAt: u.nextCheckAt ?? null,
      lastCheck: last ? { at: last.at, by: userRef(map, last.by), ok: last.ok, comment: last.comment } : null,
      holderName: u.issueId ? issues.find((i) => String(i._id) === String(u.issueId))?.holderName ?? '—' : null,
    };
  }

  private issueLine(i: PpeIssueDocument, map: UserMap, now: Date): IssueLine {
    return {
      id: String(i._id), siteId: String(i.siteId), siteName: this.sites.name(String(i.siteId)), item: i.item, size: i.size ?? '', quantity: i.quantity ?? 1, status: i.status,
      reason: i.reason ?? 'new', note: i.note ?? '', holderId: i.holderId ? String(i.holderId) : null, holderName: i.holderName, unitId: i.unitId ? String(i.unitId) : null,
      serial: i.serial ?? '', requestedAt: i.requestedAt ?? null, givenAt: i.givenAt ?? null, givenBy: userRef(map, i.givenBy), receivedAt: i.receivedAt ?? null,
      replaceAt: i.replaceAt ?? null, due: WITH_HOLDER.includes(i.status) && !!i.replaceAt && i.replaceAt.getTime() - now.getTime() <= RENEW_BEFORE_DAYS * DAY,
      endedAt: i.endedAt ?? null, endComment: i.endComment ?? '', replacesId: i.replacesId ? String(i.replacesId) : null,
    };
  }
}
