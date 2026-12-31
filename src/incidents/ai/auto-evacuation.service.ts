import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuthUser } from '../../common/decorators';
import { decidesOn } from '../../common/site-scope';
import { EmergenciesService } from '../../emergencies/emergencies.service';
import { EmergencyKind } from '../../emergencies/emergency.schema';
import { LiveHub } from '../../live/live.hub';
import { NotificationKind } from '../../notifications/notification.schema';
import { NotificationsService } from '../../notifications/notifications.service';
import { SettingsService } from '../../settings/settings.service';
import { MarkerKind } from '../../sites/site.schema';
import { SitesService } from '../../sites/sites.service';
import { userSiteIds } from '../../users/user.schema';
import { UsersService } from '../../users/users.service';
import { IncidentStatus } from '../incident.enums';
import { AutoEvacuation, Incident, IncidentDocument } from '../incident.schema';
import { MediaKind, TranscriptStatus } from '../media/media.types';
import { dangerToEvacuate, exitsNear } from './evacuation-rule';

/** Au-delà, rien ne part tout seul : un rapport écrit hors ligne arrive tard, le danger a pu passer. La personne décide. */
const TOO_OLD_MS = 10 * 60_000;
/** Au-delà, ce rapport ne fait plus évacuer du tout. */
const LAST_CALL_MS = 60 * 60_000;

const KIND_TEXT: Record<EmergencyKind, string> = { unknown: 'danger', fire: 'feu', gas: 'gaz', injury: 'blessé', other: 'fuite grave' };

/**
 * L'analyse voit un danger qui s'étend : le site est évacué sans attendre un responsable.
 * Le compte à rebours est tenu par le serveur : si le téléphone tombe ou perd le réseau, l'évacuation part quand même.
 */
@Injectable()
export class AutoEvacuationService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(AutoEvacuationService.name);
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    private readonly emergencies: EmergenciesService,
    private readonly sites: SitesService,
    private readonly users: UsersService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly live: LiveHub,
  ) {}

  /** Serveur redémarré pendant un compte à rebours : il reprend où il en était. */
  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    for (const d of await this.incidents.find({ 'evacuation.status': 'counting' }).exec().catch(() => [])) this.plan(String(d._id), d.evacuation!.at!);
  }

  onModuleDestroy() {
    for (const t of this.timers.values()) clearTimeout(t);
  }

  /** À la fin de chaque analyse. Une seule évacuation par rapport, même si l'analyse est refaite. */
  async consider(id: string): Promise<void> {
    const doc = await this.incidents.findById(id).exec();
    if (!doc || doc.status !== IncidentStatus.Draft || !doc.aiDraft?.proposal) return;
    if (doc.evacuation && doc.evacuation.status !== 'asking') return;
    const rules = await this.settings.get();
    if (!rules.autoEvacuation) return;
    const said = (doc.media ?? []).filter((m) => m.kind === MediaKind.Audio && m.transcript?.status === TranscriptStatus.Done).map((m) => m.transcript.text).join(' ');
    const p = doc.aiDraft.proposal ?? {};
    const kind = dangerToEvacuate({
      type: p.type, severity: doc.aiDraft.suggestedSeverity, labels: doc.aiDraft.detections ?? [], said,
      written: [p.title, p.description, ...(Array.isArray(p.hazards) ? p.hazards : [])].filter(Boolean).join(' '),
    });
    if (!kind) return;
    const siteId = await this.siteOf(doc);
    if (!siteId || Date.now() - doc.occurredAt.getTime() > TOO_OLD_MS) return this.set(id, { status: 'asking', kind, siteId: siteId ? new Types.ObjectId(siteId) : null });
    await this.count(id, kind, siteId, rules.autoEvacuationDelay);
  }

  /** Réponse du déclarant pendant le compte à rebours. */
  async decide(user: AuthUser, id: string, action: 'cancel' | 'now' | 'site', siteId?: string): Promise<void> {
    const doc = await this.incidents.findById(id).exec().catch(() => null);
    if (!doc) throw new NotFoundException('Incident introuvable');
    const e = doc.evacuation;
    const where = siteId ?? (e?.siteId ? String(e.siteId) : null);
    if (String(doc.reporterId) !== user.id && !(where && decidesOn(user, where))) throw new ForbiddenException('Réservé au déclarant et aux responsables du site');
    if (!e || e.status === 'skipped') throw new BadRequestException('Aucune évacuation prévue pour ce rapport');
    if (e.status === 'started') throw new ConflictException('L’évacuation est déjà lancée : terminez-la depuis l’alerte');
    if (action === 'cancel') return this.cancel(doc, user);
    if (Date.now() - doc.occurredAt.getTime() > LAST_CALL_MS) throw new BadRequestException('Ce rapport est trop ancien. Lancez l’évacuation depuis « Urgence ».');
    if (!where) throw new BadRequestException({ statusCode: 400, code: 'site_needed', message: 'Indiquez le site' });
    if (!(await this.sites.exists(where))) throw new BadRequestException('Site inconnu ou désactivé');
    if (action === 'site') return this.count(id, e.kind, where, (await this.settings.get()).autoEvacuationDelay);
    await this.set(id, { status: 'counting', kind: e.kind, siteId: new Types.ObjectId(where), avoid: await this.avoid(doc, where), at: new Date() });
    await this.fire(id);
  }

  /** Mon rapport attend une réponse : l'écran s'ouvre même si j'ai quitté le formulaire. */
  async mine(user: AuthUser): Promise<string[]> {
    const docs = await this.incidents.find({ reporterId: new Types.ObjectId(user.id), 'evacuation.status': { $in: ['counting', 'asking'] } }).exec();
    // Une question sans réponse vieillit avec le rapport ; un compte à rebours, jamais.
    return docs.filter((d) => d.evacuation!.status === 'counting' || (d.status === IncidentStatus.Draft && Date.now() - d.occurredAt.getTime() < TOO_OLD_MS)).map((d) => String(d._id));
  }

  private async cancel(doc: IncidentDocument, user: AuthUser) {
    const id = String(doc._id), e = doc.evacuation!;
    this.stop(id);
    if (e.status === 'cancelled') return;
    await this.set(id, { ...plain(e), status: 'cancelled', by: new Types.ObjectId(user.id) });
    if (e.status !== 'counting') return; // rien n'allait partir : le rapport suit son chemin normal
    // Un responsable sait toujours qu'un danger grave a été signalé, et par qui il a été écarté.
    const name = (await this.users.findById(user.id))?.fullName ?? '';
    const n = {
      kind: NotificationKind.IncidentCritical, incidentId: null,
      title: `Évacuation annulée · ${this.sites.name(e.siteId ? String(e.siteId) : null) ?? 'site inconnu'} : ${KIND_TEXT[e.kind]} signalé`,
      body: `${name} a répondu qu’il n’y a pas de danger immédiat. Vérifiez avec lui.`,
    };
    await this.notifications.notify(await this.emergencies.leadsOf(e.siteId), n, user.id);
  }

  // ---------- compte à rebours ----------

  private async count(id: string, kind: EmergencyKind, siteId: string, seconds: number) {
    const doc = (await this.incidents.findById(id).exec())!;
    if (await this.emergencies.isEvacuating(siteId)) return this.set(id, { status: 'skipped', kind, siteId: new Types.ObjectId(siteId) });
    const at = new Date(Date.now() + seconds * 1000);
    await this.set(id, { status: 'counting', kind, siteId: new Types.ObjectId(siteId), avoid: await this.avoid(doc, siteId), at });
    this.plan(id, at);
  }

  private plan(id: string, at: Date) {
    this.stop(id);
    this.timers.set(id, setTimeout(() => void this.fire(id).catch((e) => this.log.error(`Évacuation automatique (${id}) : ${(e as Error).message}`)), Math.max(0, at.getTime() - Date.now())));
  }

  private stop(id: string) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  private async fire(id: string) {
    this.stop(id);
    const doc = await this.incidents.findById(id).exec();
    const e = doc?.evacuation;
    if (!doc || e?.status !== 'counting' || !e.siteId) return; // annulée au dernier moment
    const reporter = await this.users.findById(String(doc.reporterId));
    if (!reporter) return;
    const who: AuthUser = { id: String(reporter._id), role: reporter.role, siteIds: userSiteIds(reporter) };
    const started = await this.emergencies.startAuto(who, { siteId: String(e.siteId), kind: e.kind, message: String(doc.aiDraft?.proposal?.title ?? doc.title ?? '').slice(0, 200), avoid: e.avoid });
    await this.set(id, { ...plain(e), status: 'started', emergencyId: started ? new Types.ObjectId(started) : null });
  }

  private async set(id: string, e: Partial<AutoEvacuation>) {
    const evacuation = { at: null, siteId: null, avoid: [], emergencyId: null, by: null, ...e } as AutoEvacuation;
    await this.incidents.updateOne({ _id: new Types.ObjectId(id) }, { $set: { evacuation } }).exec();
    const doc = await this.incidents.findById(id).exec();
    if (doc) this.live.changed('incidents', [String(doc.reporterId)]);
  }

  // ---------- où, et par où sortir ----------

  /** Site du rapport, sinon celui cité dans la note, sinon le plus proche, sinon le seul site de la personne. */
  private async siteOf(doc: IncidentDocument): Promise<string | null> {
    const known = doc.siteId ?? doc.aiDraft?.suggestedSiteId;
    if (known && (await this.sites.exists(String(known)))) return String(known);
    const reporter = await this.users.findById(String(doc.reporterId));
    const [lng, lat] = doc.location?.coordinates ?? [];
    return this.emergencies.nearestSite(reporter ? userSiteIds(reporter) : [], lat, lng);
  }

  /** Un plan illisible ne doit jamais empêcher de faire sortir les gens. */
  private async avoid(doc: IncidentDocument, siteId: string) {
    return this.nearDanger(doc, siteId).catch((e) => {
      this.log.warn(`Issues proches du danger inconnues : ${(e as Error).message}`);
      return [];
    });
  }

  private async nearDanger(doc: IncidentDocument, siteId: string) {
    const site = await this.sites.find(siteId);
    const zoneId = doc.zoneId ?? doc.aiDraft?.suggestedZoneId;
    const zone = zoneId ? (site.zones ?? []).find((z) => String(z._id) === String(zoneId) && !z.removed) : null;
    return exitsNear(site.plan, (site.markers ?? []).filter((m) => m.kind === MarkerKind.Exit), zone);
  }
}

const plain = (e: AutoEvacuation): AutoEvacuation => ({ status: e.status, kind: e.kind, at: e.at, siteId: e.siteId, avoid: e.avoid.map(({ x, y }) => ({ x, y })), emergencyId: e.emergencyId, by: e.by });
