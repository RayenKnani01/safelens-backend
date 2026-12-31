import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { Counter } from '../common/counter.schema';
import { AuthUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { decidesOn } from '../common/site-scope';
import { NotificationKind } from '../notifications/notification.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { PhoneAlertsService } from '../notifications/phone-alerts.service';
import { MarkerKind } from '../sites/site.schema';
import { SitesService } from '../sites/sites.service';
import { isUsable, UserDocument, userSiteIds } from '../users/user.schema';
import { userRef, UserRef } from '../users/users.lookup';
import { UsersService } from '../users/users.service';
import { AnswerDto, CloseEmergencyDto, DetailsDto, ExitDto, PositionDto, SiteEmergencyDto, StartDto } from './emergency.dto';
import { AvoidedExit, Emergency, EmergencyDocument, EmergencyKind, EmergencyPerson, PersonStatus as P, Position } from './emergency.schema';

/** Rôles de terrain : ils peuvent lancer un SOS et comptent dans l'appel de leurs sites. */
export const FIELD_ROLES = [Role.Inspector, Role.Supervisor, Role.HseManager];
/** Voient toutes les alertes. */
const WATCH_ALL = [Role.HseManager, Role.Admin, Role.Viewer];
/** Au-delà, la position ne désigne plus un site avec assez de certitude. */
const SITE_RADIUS_KM = 50;
/** Avantage donné à un site où la personne travaille : les positions des sites sont approximatives. */
const OWN_SITE_BONUS_KM = 15;
export const REMIND_EVERY_MS = 2 * 60_000;
export const MAX_REMINDERS = 5;
const RETRIES = 12;

const KIND_TEXT: Record<EmergencyKind, string> = {
  unknown: 'Danger à préciser', fire: 'Feu', gas: 'Gaz', injury: 'Blessé', other: 'Autre danger',
};

/** Une urgence se lit sans attendre une traduction : l'arabe suit toujours le français. */
const AR = {
  evacuate: 'طوارئ: أخلوا المكان الآن. قل إن كنت في أمان.',
  drill: 'تمرين: أخلوا المكان. قل إن كنت في أمان.',
  sos: 'زميلك يحتاج إلى مساعدة. قل إن كنت في أمان.',
  missing: 'لم ترد على النداء. قل إن كنت في أمان.',
};

export interface PersonView {
  user: UserRef; role: string | null; status: P; at: Date | null; by: UserRef | null; note: string; position: Position | null;
  /** Son téléphone sonne même DerrickSafe fermé. Visible des responsables. */
  reachable: boolean | null;
}
export interface EmergencyResponse {
  id: string; reference: string; siteId: string; siteName: string | null; assemblyPoint: string; emergencyPhone: string;
  /** Quelqu'un a appelé à l'aide, ou un responsable fait évacuer. */
  type: 'sos' | 'evacuation'; drill: boolean; kind: EmergencyKind; message: string; active: boolean;
  /** Tout le monde doit sortir ; faux pour un SOS seul. */
  evacuate: boolean;
  /** Décidée par l'analyse d'un rapport : le déclarant doit sortir lui aussi. */
  auto: boolean;
  /** Issues à ne pas prendre, à leur place sur le plan du site. */
  avoid: AvoidedExit[];
  startedBy: UserRef | null; startedAt: Date; position: Position | null;
  counts: Record<P, number> & { total: number };
  /** Ma réponse ; null si je ne suis pas dans l'appel. */
  mine: P | null;
  reminders: number;
  closedAt: Date | null; closedBy: UserRef | null; outcome: string; comment: string;
  /** Temps mis pour que tout le monde ait répondu, en secondes. */
  completeAfter: number | null;
  can: { lead: boolean; falseAlarm: boolean };
}
export interface EmergencyDetail extends EmergencyResponse {
  people: PersonView[];
  events: { event: string; at: Date; by: UserRef | null; target: UserRef | null; comment: string }[];
}
export interface SiteReadiness { siteId: string; siteName: string; assemblyPoint: string; emergencyPhone: string; people: { user: UserRef; role: string; reachable: boolean }[] }

/** SOS et évacuation : prévenir tout le site, puis savoir qui est en sécurité et qui manque. */
@Injectable()
export class EmergenciesService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(EmergenciesService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @InjectModel(Emergency.name) private readonly emergencies: Model<Emergency>,
    @InjectModel(Counter.name) private readonly counters: Model<Counter>,
    private readonly users: UsersService,
    private readonly sites: SitesService,
    private readonly notifications: NotificationsService,
    private readonly phones: PhoneAlertsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.sweep().catch((e) => this.log.warn(`Relances d'urgence : ${(e as Error).message}`)), 20_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------- déclenchement ----------

  async start(user: AuthUser, dto: StartDto): Promise<EmergencyDetail> {
    const me = new Types.ObjectId(user.id);
    if (dto.clientUuid) {
      const same = await this.emergencies.findOne({ clientUuid: dto.clientUuid, startedBy: me }).exec();
      if (same) return this.detail(same, user);
    }
    const siteId = await this.siteFor(user, dto);
    if ((dto.type !== 'sos' || dto.drill) && !this.leads(user, siteId)) throw new ForbiddenException('Seul un responsable du site peut lancer une évacuation ou un exercice');
    return this.launch(user, siteId, dto);
  }

  /**
   * L'analyse d'un rapport a vu un danger qui s'étend : pas besoin d'être responsable.
   * Rend l'alerte lancée ou complétée ; null si le site évacue déjà.
   */
  async startAuto(reporter: AuthUser, o: { siteId: string; kind: EmergencyKind; message: string; avoid: ExitDto[] }): Promise<string | null> {
    if (await this.isEvacuating(o.siteId)) return null;
    return (await this.launch(reporter, o.siteId, { type: 'evacuation', kind: o.kind, message: o.message, avoid: o.avoid }, true)).id;
  }

  async isEvacuating(siteId: string): Promise<boolean> {
    const d = await this.emergencies.findOne({ siteId: new Types.ObjectId(siteId), active: true }).exec();
    return !!d && !d.drill && mustLeave(d);
  }

  /** Responsables à prévenir pour ce site. */
  leadsOf(siteId: unknown): Promise<Types.ObjectId[]> {
    return this.watchers(siteId);
  }

  private async launch(user: AuthUser, siteId: string, dto: StartDto, auto = false): Promise<EmergencyDetail> {
    const me = new Types.ObjectId(user.id);
    const sos = dto.type === 'sos';
    const drill = dto.drill === true;

    const avoid = await this.exitsToAvoid(siteId, dto.avoid, false);

    const current = await this.emergencies.findOne({ siteId: new Types.ObjectId(siteId), active: true }).exec();
    if (current) {
      if (drill) throw new ConflictException(current.drill ? 'Un exercice est déjà en cours sur ce site' : 'Une vraie alerte est en cours sur ce site');
      if (!current.drill) return sos ? this.join(current, user, dto) : this.evacuateNow(current, user, dto, avoid, auto);
      // Un vrai danger pendant un exercice : l'exercice s'arrête, tout le monde est rappelé.
      await this.finish(String(current._id), null, 'interrupted', 'Vraie alerte pendant l’exercice');
    }

    const now = new Date();
    const position = toPosition(dto, now);
    const people = (await this.staff(siteId)).map((u): EmergencyPerson => person(u._id));
    if (sos) {
      const mine = people.find((p) => String(p.userId) === user.id) ?? (people.push(person(me)), people[people.length - 1]);
      Object.assign(mine, { status: P.Help, at: now, by: me, position });
    }
    if (auto && !people.some((p) => String(p.userId) === user.id)) people.push(person(me)); // de passage sur ce site : il doit sortir aussi
    let doc: EmergencyDocument;
    try {
      doc = await this.emergencies.create({
        reference: await this.nextReference(now.getFullYear()), siteId: new Types.ObjectId(siteId), drill,
        kind: dto.kind ?? EmergencyKind.Unknown, message: dto.message ?? '', avoid, evacuate: !sos, auto, active: true, startedBy: me, startedAt: now,
        position: sos ? position : null, people,
        events: [{ event: sos ? 'sos' : drill ? 'drill' : auto ? 'auto' : 'evacuation', at: now, by: me, target: null, comment: [dto.message, avoidText(avoid)].filter(Boolean).join(' · ') }],
        reminders: 0, remindedAt: now, clientUuid: dto.clientUuid ?? null,
      });
    } catch (e) {
      // Quelqu'un a appuyé au même instant : on rejoint son alerte.
      if ((e as { code?: number }).code !== 11000) throw e;
      const first = await this.emergencies.findOne({ siteId: new Types.ObjectId(siteId), active: true }).exec();
      if (!first) throw e;
      return sos ? this.join(first, user, dto) : this.evacuateNow(first, user, dto, avoid, auto);
    }
    await this.announce(doc, auto ? null : user.id);
    return this.detail(doc, user);
  }

  /** Une alerte existe déjà sur ce site : la personne y est ajoutée comme ayant besoin d'aide. */
  private async join(current: EmergencyDocument, user: AuthUser, dto: StartDto): Promise<EmergencyDetail> {
    // La position peut désigner un site où elle ne travaille pas d'habitude : elle entre quand même dans l'appel.
    return this.setStatus(user, String(current._id), user.id, { ...pick(dto), status: 'help', note: dto.message }, false, true);
  }

  /** Quelqu'un a déjà appelé à l'aide sur ce site : l'alerte devient une évacuation, et tout le monde est rappelé. */
  private async evacuateNow(current: EmergencyDocument, user: AuthUser, dto: StartDto, avoid: AvoidedExit[], auto = false): Promise<EmergencyDetail> {
    const id = String(current._id);
    // Évacuation déjà en cours : un second responsable peut seulement la préciser.
    if (mustLeave(current)) return dto.kind || dto.message || avoid.length ? this.describe(user, id, { kind: dto.kind, message: dto.message, avoid: avoid.length ? avoid : undefined }) : this.detail(current, user);
    const doc = await this.change(id, auto ? null : user, (d) => {
      const now = new Date();
      Object.assign(d, { evacuate: true, auto, avoid, reminders: 0, remindedAt: now });
      if (dto.kind && dto.kind !== EmergencyKind.Unknown) d.kind = dto.kind;
      if (dto.message) d.message = dto.message;
      // « En sécurité » répondait au SOS, pas à l'ordre de sortir.
      for (const p of d.people) if (p.status === P.Safe) Object.assign(p, { status: P.Waiting, at: null, by: null, note: '' });
      this.event(d, auto ? 'auto' : 'evacuation', user.id, null, [dto.message, avoidText(avoid)].filter(Boolean).join(' · '), now);
    });
    await this.announce(doc, auto ? null : user.id);
    return this.detail(doc, user);
  }

  /** Site indiqué, sinon le plus proche de la position, sinon le seul site de la personne. */
  private async siteFor(user: AuthUser, dto: StartDto): Promise<string> {
    if (dto.siteId) {
      if (!(await this.sites.exists(dto.siteId))) throw new BadRequestException('Site inconnu ou désactivé');
      return dto.siteId;
    }
    const best = await this.nearestSite(user.siteIds ?? [], dto.lat, dto.lng);
    if (best) return best;
    throw new BadRequestException({ statusCode: 400, code: 'site_needed', message: 'Indiquez le site' });
  }

  /** Site le plus proche de la position, sinon le seul site de la personne. */
  async nearestSite(own: string[], lat?: number, lng?: number): Promise<string | null> {
    if (lat !== undefined && lng !== undefined) {
      const near = (await this.sites.list({ lat, lng })).filter((s) => (s.distanceKm ?? Infinity) <= SITE_RADIUS_KM);
      const mine = near.find((s) => own.includes(s.id));
      const best = mine && mine.distanceKm! <= near[0].distanceKm! + OWN_SITE_BONUS_KM ? mine : near[0];
      if (best) return best.id;
    }
    return own.length === 1 && (await this.sites.exists(own[0])) ? own[0] : null;
  }

  /**
   * Les issues doivent être celles du plan, et il en reste toujours au moins une à proposer.
   * Au départ d'une alerte (`strict` faux), une issue enlevée du plan entre-temps ne retarde pas l'évacuation.
   */
  private async exitsToAvoid(siteId: string, spots: ExitDto[] | undefined, strict = true): Promise<AvoidedExit[]> {
    if (!spots?.length) return [];
    const exits = ((await this.sites.find(siteId)).markers ?? []).filter((m) => m.kind === MarkerKind.Exit);
    const avoid = exits.filter((m) => spots.some((s) => sameSpot(s, m)));
    if (strict && spots.some((s) => !exits.some((m) => sameSpot(s, m)))) throw new BadRequestException('Cette issue n’est plus sur le plan : rechargez la page');
    if (exits.length && avoid.length === exits.length) throw new BadRequestException('Laissez au moins une issue de secours');
    return avoid.map((m) => ({ label: m.label ?? '', x: m.x, y: m.y }));
  }

  /** Personnes qui travaillent sur ce site. */
  private async staff(siteId: string): Promise<UserDocument[]> {
    return (await this.users.list()).filter((u) => isUsable(u) && FIELD_ROLES.includes(u.role) && userSiteIds(u).includes(siteId));
  }

  private async announce(doc: EmergencyDocument, exceptUserId: string | null) {
    const by = (await this.users.findById(String(doc.startedBy)))?.fullName ?? '';
    const where = this.sites.name(String(doc.siteId)) ?? 'votre site';
    const sos = !mustLeave(doc);
    const everyone = [...doc.people.map((p) => p.userId), ...(await this.watchers(doc.siteId))];
    const text = [doc.kind === EmergencyKind.Unknown ? '' : KIND_TEXT[doc.kind], doc.message, avoidText(doc.avoid), doc.auto ? `Lancée automatiquement après le rapport de ${by}` : '', 'Dites si vous êtes en sécurité.'].filter(Boolean).join(' · ');
    await this.notifications.notify(everyone, {
      kind: doc.drill ? NotificationKind.EmergencyDrill : NotificationKind.EmergencyStarted, targetId: doc._id,
      title: doc.drill ? `EXERCICE · ${where} : répondez à l’appel` : sos ? `SOS · ${where} : ${by} a besoin d’aide` : `URGENCE · ${where} : évacuez`,
      body: `${text}\n${doc.drill ? AR.drill : sos ? AR.sos : AR.evacuate}`,
    }, exceptUserId ?? undefined);
  }

  /** Responsables HSE, et superviseurs sans site affecté (ils suivent tous les sites). */
  private async watchers(siteId: unknown): Promise<Types.ObjectId[]> {
    const all = [...(await this.users.list(Role.HseManager)), ...(await this.users.list(Role.Supervisor))].filter(isUsable);
    return all.filter((u) => u.role === Role.HseManager || !userSiteIds(u).length || userSiteIds(u).includes(String(siteId))).map((u) => u._id as Types.ObjectId);
  }

  // ---------- appel ----------

  async answer(user: AuthUser, id: string, dto: AnswerDto): Promise<EmergencyDetail> {
    return this.setStatus(user, id, user.id, dto, false);
  }

  /** Un responsable répond pour quelqu'un qu'il a vu, ou qu'il a joint autrement. */
  async answerFor(user: AuthUser, id: string, personId: string, dto: AnswerDto): Promise<EmergencyDetail> {
    if (!isValidObjectId(personId)) throw new NotFoundException('Personne introuvable');
    return this.setStatus(user, id, personId, { status: dto.status, note: dto.note }, true);
  }

  private async setStatus(user: AuthUser, id: string, personId: string, dto: AnswerDto, byLead: boolean, joining = false) {
    let was: P | null = null;
    const doc = await this.change(id, joining ? null : user, (d) => {
      if (byLead && !this.leads(user, d.siteId)) throw new ForbiddenException('Réservé aux responsables du site');
      const now = new Date();
      let p = d.people.find((x) => String(x.userId) === personId);
      if (!p) {
        // Un responsable ne peut pas ajouter un inconnu ; quelqu'un de passage sur le site peut répondre pour lui-même.
        if (byLead) throw new NotFoundException('Cette personne n’est pas dans l’appel');
        d.people.push(person(new Types.ObjectId(personId)));
        p = d.people[d.people.length - 1];
      }
      was = p.status;
      p.status = dto.status as P;
      p.at = now;
      p.by = new Types.ObjectId(user.id);
      p.note = dto.note ?? '';
      p.position = toPosition(dto, now) ?? p.position;
      this.event(d, dto.status, user.id, byLead ? personId : null, dto.note ?? '', now);
    });
    if (dto.status === 'help' && was !== P.Help) {
      const name = (await this.users.findById(personId))?.fullName ?? '';
      await this.notifications.notify(await this.watchers(doc.siteId), {
        kind: doc.drill ? NotificationKind.EmergencyDrill : NotificationKind.EmergencyHelp, targetId: doc._id,
        title: `${doc.drill ? 'EXERCICE : ' : ''}${name} a besoin d’aide`, body: [this.sites.name(String(doc.siteId)), dto.note].filter(Boolean).join(' · '),
      }, user.id);
    }
    return this.detail(doc, user);
  }

  /** Position plus précise, ou nouvelle position de quelqu'un qui attend de l'aide. */
  async move(user: AuthUser, id: string, dto: PositionDto): Promise<EmergencyDetail> {
    const position = toPosition(dto, new Date());
    if (!position) throw new BadRequestException('Position manquante');
    const doc = await this.change(id, user, (d) => {
      const p = d.people.find((x) => String(x.userId) === user.id);
      if (!p) throw new NotFoundException('Vous n’êtes pas dans cet appel');
      p.position = position;
      if (String(d.startedBy) === user.id && d.events[0]?.event === 'sos') d.position = position;
    });
    return this.detail(doc, user);
  }

  /** Nature du danger, précisée après coup : l'alerte part d'abord. */
  async describe(user: AuthUser, id: string, dto: DetailsDto): Promise<EmergencyDetail> {
    let changed = false, moved = false;
    const avoid = dto.avoid && (await this.exitsToAvoid(String((await this.load(id, user)).siteId), dto.avoid));
    const doc = await this.change(id, user, (d) => {
      if (String(d.startedBy) !== user.id && !this.leads(user, d.siteId)) throw new ForbiddenException('Réservé à l’auteur de l’alerte et aux responsables');
      changed = (dto.kind !== undefined && dto.kind !== d.kind) || (dto.message !== undefined && dto.message !== d.message);
      moved = !!avoid && (avoid.length !== (d.avoid ?? []).length || avoid.some((a) => !d.avoid.some((b) => sameSpot(a, b))));
      if (moved) {
        if (!this.leads(user, d.siteId)) throw new ForbiddenException('Réservé aux responsables du site');
        d.avoid = avoid!;
        this.event(d, 'exits', user.id, null, avoidText(avoid!) || 'Toutes les issues sont ouvertes');
      }
      if (!changed) return;
      if (dto.kind !== undefined) d.kind = dto.kind;
      if (dto.message !== undefined) d.message = dto.message;
      this.event(d, 'details', user.id, null, [KIND_TEXT[d.kind], d.message].filter(Boolean).join(' · '));
    });
    if (changed || moved) {
      await this.notifications.notify([...doc.people.filter((p) => p.status !== P.Away).map((p) => p.userId), ...(await this.watchers(doc.siteId))], {
        kind: doc.drill ? NotificationKind.EmergencyDrill : NotificationKind.EmergencyStarted, targetId: doc._id,
        title: `${doc.drill ? 'EXERCICE' : 'URGENCE'} · ${this.sites.name(String(doc.siteId)) ?? 'votre site'} : ${moved && !changed ? 'les issues ont changé' : KIND_TEXT[doc.kind].toLowerCase()}`,
        body: [doc.message, moved && !doc.avoid.length ? 'Toutes les issues sont ouvertes' : avoidText(doc.avoid)].filter(Boolean).join(' · '),
      }, user.id);
    }
    return this.detail(doc, user);
  }

  async remind(user: AuthUser, id: string): Promise<EmergencyDetail> {
    const doc = await this.change(id, user, (d) => {
      if (!this.leads(user, d.siteId)) throw new ForbiddenException('Réservé aux responsables du site');
      if (d.remindedAt && Date.now() - d.remindedAt.getTime() < 15_000) throw new BadRequestException('Relance déjà envoyée : attendez quelques secondes');
      d.reminders++;
      d.remindedAt = new Date();
      this.event(d, 'reminder', user.id);
    });
    await this.callMissing(doc);
    return this.detail(doc, user);
  }

  /** Toutes les 20 secondes : rappelle ceux qui n'ont pas répondu, cinq fois au plus. */
  async sweep(now = new Date()): Promise<number> {
    let n = 0;
    for (const d of await this.emergencies.find({ active: true }).exec()) {
      const missing = d.people.some((p) => p.status === P.Waiting);
      if (!missing || d.reminders >= MAX_REMINDERS || now.getTime() - (d.remindedAt ?? d.startedAt).getTime() < REMIND_EVERY_MS) continue;
      const doc = await this.change(String(d._id), null, (x) => {
        x.reminders++;
        x.remindedAt = now;
        this.event(x, 'reminder', null, null, '', now);
      }).catch(() => null); // terminée entre-temps
      if (!doc) continue;
      await this.callMissing(doc);
      n++;
    }
    return n;
  }

  private async callMissing(doc: EmergencyDocument) {
    await this.notifications.notify(doc.people.filter((p) => p.status === P.Waiting).map((p) => p.userId), {
      kind: doc.drill ? NotificationKind.EmergencyDrill : NotificationKind.EmergencyReminder, targetId: doc._id,
      title: `${doc.drill ? 'EXERCICE' : 'URGENCE'} : vous n’avez pas répondu`, body: `On vous cherche. Dites si vous êtes en sécurité.\n${AR.missing}`,
    });
  }

  // ---------- fin ----------

  async close(user: AuthUser, id: string, dto: CloseEmergencyDto): Promise<EmergencyDetail> {
    const d = await this.load(id, user);
    const lead = this.leads(user, d.siteId);
    if (!lead && !(String(d.startedBy) === user.id && dto.outcome === 'false_alarm')) throw new ForbiddenException('Seul un responsable du site peut terminer l’alerte');
    if (!d.active) throw new ConflictException('Cette alerte est déjà terminée');
    const open = d.people.filter((p) => p.status === P.Waiting || p.status === P.Help).length;
    if (dto.outcome === 'resolved' && open && (dto.comment ?? '').length < 5) {
      throw new BadRequestException({ statusCode: 400, code: 'people_missing', message: `${open} personne(s) sans réponse ou en attente d’aide : expliquez pourquoi vous terminez.` });
    }
    return this.detail(await this.finish(id, user, dto.outcome, dto.comment ?? ''), user);
  }

  private async finish(id: string, user: AuthUser | null, outcome: string, comment: string): Promise<EmergencyDocument> {
    const doc = await this.change(id, user, (d) => {
      const now = new Date();
      Object.assign(d, { active: false, closedAt: now, closedBy: user ? new Types.ObjectId(user.id) : null, outcome, comment });
      // Suivre quelqu'un n'a de sens que pendant l'alerte : seule la position de l'appel est gardée.
      for (const p of d.people) p.position = null;
      this.event(d, outcome, user?.id ?? null, null, comment, now);
    });
    await this.notifications.notify([...doc.people.map((p) => p.userId), ...(await this.watchers(doc.siteId))], {
      kind: NotificationKind.EmergencyEnded, targetId: doc._id,
      title: `${doc.drill ? 'Exercice terminé' : outcome === 'false_alarm' ? 'Fausse alerte' : 'Urgence terminée'} · ${this.sites.name(String(doc.siteId)) ?? 'votre site'}`,
      body: comment,
    }, user?.id);
    return doc;
  }

  // ---------- lecture ----------

  /** Alertes en cours qui me concernent. */
  async active(user: AuthUser): Promise<EmergencyResponse[]> {
    const docs = await this.emergencies.find({ active: true }).sort({ startedAt: -1 }).exec();
    return Promise.all(docs.filter((d) => this.sees(user, d)).map((d) => this.summary(d, user)));
  }

  async history(user: AuthUser): Promise<EmergencyResponse[]> {
    const docs = await this.emergencies.find({ active: false } as FilterQuery<Emergency>).sort({ startedAt: -1 }).limit(100).exec();
    return Promise.all(docs.filter((d) => this.sees(user, d)).map((d) => this.summary(d, user)));
  }

  async get(user: AuthUser, id: string): Promise<EmergencyDetail> {
    return this.detail(await this.load(id, user), user);
  }

  /** Avant l'urgence : qui sera appelé sur chaque site, et quels téléphones sonneront. */
  async readiness(user: AuthUser): Promise<SiteReadiness[]> {
    const people = (await this.users.list()).filter((u) => isUsable(u) && FIELD_ROLES.includes(u.role));
    const reachable = await this.phones.enabledAmong(people.map((u) => String(u._id)));
    return (await this.sites.list()).filter((s) => WATCH_ALL.includes(user.role) || this.leads(user, s.id)).map((s) => ({
      siteId: s.id, siteName: s.name, assemblyPoint: s.assemblyPoint, emergencyPhone: s.emergencyPhone,
      people: people.filter((u) => userSiteIds(u).includes(s.id)).map((u) => ({ user: { id: String(u._id), fullName: u.fullName }, role: u.role, reachable: reachable.has(String(u._id)) })),
    }));
  }

  async updateSite(user: AuthUser, siteId: string, dto: SiteEmergencyDto) {
    if (!(await this.sites.exists(siteId))) throw new NotFoundException('Site introuvable');
    if (!this.leads(user, siteId)) throw new ForbiddenException('Réservé aux responsables du site');
    return this.sites.setEmergency(siteId, dto);
  }

  private leads(user: AuthUser, siteId: unknown): boolean {
    return user.role === Role.Admin || decidesOn(user, siteId);
  }

  private sees(user: AuthUser, d: EmergencyDocument): boolean {
    return WATCH_ALL.includes(user.role) || this.leads(user, d.siteId) || !!user.siteIds?.includes(String(d.siteId)) || d.people.some((p) => String(p.userId) === user.id);
  }

  private async load(id: string, user: AuthUser | null): Promise<EmergencyDocument> {
    const d = isValidObjectId(id) ? await this.emergencies.findById(id).exec() : null;
    if (!d || (user && !this.sees(user, d))) throw new NotFoundException('Alerte introuvable');
    return d;
  }

  /** Beaucoup de personnes répondent en même temps : on relit et on recommence si quelqu'un a écrit entre-temps. */
  private async change(id: string, user: AuthUser | null, fn: (d: EmergencyDocument) => void): Promise<EmergencyDocument> {
    for (let i = 0; i < RETRIES; i++) {
      const d = await this.load(id, user);
      if (!d.active) throw new ConflictException('Cette alerte est terminée');
      fn(d);
      try {
        await d.save();
        return d;
      } catch (e) {
        if ((e as Error).name !== 'VersionError') throw e;
        await new Promise((r) => setTimeout(r, 10 + Math.random() * 40 * (i + 1)));
      }
    }
    throw new ConflictException('Trop de réponses en même temps : réessayez');
  }

  private event(d: EmergencyDocument, event: string, by: string | null, target: string | null = null, comment = '', at = new Date()) {
    d.events.push({ event, at, by: by ? new Types.ObjectId(by) : null, target: target ? new Types.ObjectId(target) : null, comment });
  }

  private async nextReference(year: number) {
    const c = await this.counters.findOneAndUpdate({ _id: `emergency-${year}` }, { $inc: { seq: 1 } }, { upsert: true, new: true }).exec();
    return `URG-${year}-${String(c!.seq).padStart(4, '0')}`;
  }

  private async summary(d: EmergencyDocument, user: AuthUser): Promise<EmergencyResponse> {
    const names = await this.users.lookup([String(d.startedBy), ...(d.closedBy ? [String(d.closedBy)] : [])]);
    const site = await this.sites.emergencyInfo(String(d.siteId));
    const count = (s: P) => d.people.filter((p) => p.status === s).length;
    const answered = d.people.length > 0 && d.people.every((p) => p.status !== P.Waiting && p.at);
    return {
      id: String(d._id), reference: d.reference, siteId: String(d.siteId), siteName: this.sites.name(String(d.siteId)), ...site,
      type: d.events[0]?.event === 'sos' ? 'sos' : 'evacuation', drill: d.drill, kind: d.kind, message: d.message, active: d.active,
      evacuate: mustLeave(d), auto: !!d.auto, avoid: (d.avoid ?? []).map((a) => ({ label: a.label, x: a.x, y: a.y })),
      startedBy: userRef(names, d.startedBy), startedAt: d.startedAt, position: plain(d.position),
      counts: { waiting: count(P.Waiting), safe: count(P.Safe), help: count(P.Help), away: count(P.Away), total: d.people.length },
      mine: d.people.find((p) => String(p.userId) === user.id)?.status ?? null, reminders: d.reminders,
      closedAt: d.closedAt, closedBy: userRef(names, d.closedBy), outcome: d.outcome, comment: d.comment,
      completeAfter: answered ? Math.round((Math.max(...d.people.map((p) => p.at!.getTime())) - d.startedAt.getTime()) / 1000) : null,
      can: { lead: d.active && this.leads(user, d.siteId), falseAlarm: d.active && String(d.startedBy) === user.id },
    };
  }

  private async detail(d: EmergencyDocument, user: AuthUser): Promise<EmergencyDetail> {
    const ids = [...d.people.flatMap((p) => [p.userId, p.by]), ...d.events.flatMap((e) => [e.by, e.target])].filter(Boolean).map(String);
    const names = await this.users.lookup(ids);
    const roles = new Map((await this.users.list()).map((u) => [String(u._id), u.role]));
    const lead = this.leads(user, d.siteId);
    const reachable = lead ? await this.phones.enabledAmong(d.people.map((p) => String(p.userId))) : null;
    const order = { help: 0, waiting: 1, safe: 2, away: 3 };
    return {
      ...(await this.summary(d, user)),
      people: d.people.map((p) => ({
        user: userRef(names, p.userId)!, role: roles.get(String(p.userId)) ?? null, status: p.status, at: p.at, by: userRef(names, p.by), note: p.note,
        // Tout le site voit où aller aider ; la position des autres reste entre eux et les responsables.
        position: lead || p.status === P.Help || String(p.userId) === user.id ? plain(p.position) : null, reachable: reachable ? reachable.has(String(p.userId)) : null,
      })).sort((a, b) => order[a.status] - order[b.status] || a.user.fullName.localeCompare(b.user.fullName, 'fr')),
      events: d.events.map((e) => ({ event: e.event, at: e.at, by: userRef(names, e.by), target: userRef(names, e.target), comment: e.comment })),
    };
  }
}

const person = (userId: unknown): EmergencyPerson => ({ userId: userId as Types.ObjectId, status: P.Waiting, at: null, by: null, note: '', position: null });
const pick = (dto: PositionDto): PositionDto => ({ lat: dto.lat, lng: dto.lng, accuracy: dto.accuracy });
/** Les alertes d'avant ce champ : tout ce qui n'a pas commencé par un SOS était une évacuation. */
const mustLeave = (d: EmergencyDocument) => !!d.evacuate || d.events[0]?.event !== 'sos';
const sameSpot = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4;
/** « N’utilisez pas : Escalier 3 ». */
const avoidText = (l: AvoidedExit[] | undefined) => (l?.length ? `N’utilisez pas : ${l.map((a) => a.label || 'issue barrée sur le plan').join(', ')}` : '');
const plain = (p: Position | null | undefined): Position | null => (p ? { lat: p.lat, lng: p.lng, accuracy: p.accuracy ?? null, at: p.at } : null);

function toPosition(dto: PositionDto, at: Date): Position | null {
  return dto.lat === undefined || dto.lng === undefined ? null : { lat: dto.lat, lng: dto.lng, accuracy: dto.accuracy ?? null, at };
}
