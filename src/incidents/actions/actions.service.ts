import {
  BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnApplicationShutdown,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { AuthUser } from '../../common/decorators';
import { Role } from '../../common/role.enum';
import { NotificationKind } from '../../notifications/notification.schema';
import { NotificationsService } from '../../notifications/notifications.service';
import { SitesService } from '../../sites/sites.service';
import { StorageService } from '../../storage/storage.service';
import { UsersService } from '../../users/users.service';
import { userRef, UserRef } from '../../users/users.lookup';
import { IncidentStatus, SEE_ALL_ROLES } from '../incident.enums';
import { Incident, IncidentDocument } from '../incident.schema';
import { IncidentsService } from '../incidents.service';
import { UploadedFileLike } from '../media/media.service';
import { MEDIA_RULES, MediaKind, normalizeMime, sniffImage } from '../media/media.types';
import { CreateActionDto, ListActionsQuery, VerifyActionDto } from './action.dto';
import { ActionDocument, ActionStatus, CorrectiveAction } from './action.schema';

/** Rôles qui assignent et vérifient les actions correctives. */
export const ACTION_MANAGER_ROLES = [Role.Supervisor, Role.HseManager];
/** Rôles à qui on peut confier une action. */
const ASSIGNABLE_ROLES = [Role.Inspector, Role.Supervisor, Role.HseManager];
/** Statuts d'incident où l'on peut ajouter des actions. */
const ACTIONABLE = [IncidentStatus.Approved, IncidentStatus.ActionsInProgress, IncidentStatus.Verification];
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export interface ActionResponse {
  id: string;
  incident: { id: string; reference: string; title: string; place: string; siteName: string | null; severity: string };
  title: string;
  description: string;
  assignee: UserRef | null;
  createdBy: UserRef | null;
  dueDate: Date;
  status: ActionStatus;
  overdue: boolean;
  fromAi: boolean;
  completionNote: string;
  /** Chemin de la photo preuve (GET avec le jeton), null si aucune. */
  proofUrl: string | null;
  completedAt: Date | null;
  verifiedAt: Date | null;
  createdAt: Date;
  history: { at: Date; by: UserRef | null; event: string; comment?: string }[];
  canComplete: boolean;
  canVerify: boolean;
}

/** Début du jour (UTC) : une échéance « aujourd'hui » n'est pas en retard. */
const startOfToday = () => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
};

@Injectable()
export class ActionsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(ActionsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectModel(CorrectiveAction.name) private readonly actions: Model<CorrectiveAction>,
    @InjectModel(Incident.name) private readonly incidentModel: Model<Incident>,
    private readonly incidents: IncidentsService,
    private readonly users: UsersService,
    private readonly notifications: NotificationsService,
    private readonly storage: StorageService,
    private readonly sites: SitesService,
  ) {}

  /** Rappel des actions en retard : au démarrage puis toutes les heures (pas en test). */
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    const run = () => this.notifyOverdue().catch((e) => this.log.warn(`Rappel des retards : ${e.message}`));
    setTimeout(run, 10_000).unref();
    this.timer = setInterval(run, 60 * 60 * 1000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------- assigner ----------

  async create(user: AuthUser, incidentId: string, dto: CreateActionDto): Promise<ActionResponse> {
    const incident = await this.incidents.findVisible(user, incidentId);
    if (!ACTIONABLE.includes(incident.status)) {
      throw new BadRequestException('Les actions correctives s’ajoutent à un incident validé');
    }
    const assignee = await this.users.findById(dto.assigneeId);
    if (!assignee || assignee.isActive === false || !ASSIGNABLE_ROLES.includes(assignee.role)) {
      throw new BadRequestException('Responsable inconnu, inactif ou non habilité');
    }
    const due = new Date(dto.dueDate);
    if (due < startOfToday()) throw new BadRequestException('L’échéance ne peut pas être dans le passé');

    const now = new Date();
    const doc = await this.actions.create({
      incidentId: incident._id,
      title: dto.title.trim(),
      description: (dto.description ?? '').trim(),
      assigneeId: assignee._id,
      dueDate: due,
      status: ActionStatus.Open,
      fromAi: !!dto.fromAi,
      createdBy: new Types.ObjectId(user.id),
      completionNote: '',
      proof: null,
      completedAt: null,
      verifiedAt: null,
      overdueNotifiedAt: null,
      escalatedAt: null,
      history: [{ at: now, by: new Types.ObjectId(user.id), event: 'created' }],
    });
    // Première action : l'incident passe en « actions en cours » ; en vérification, il y revient.
    if (incident.status !== IncidentStatus.ActionsInProgress) {
      await this.incidents.systemTransition(incident, IncidentStatus.ActionsInProgress, user.id, 'Action corrective ajoutée');
    }
    await this.notifications.notify([assignee._id], {
      kind: NotificationKind.ActionAssigned,
      title: `Action à réaliser : ${doc.title}`,
      body: `${incident.reference} · échéance ${due.toLocaleDateString('fr-FR')}`,
      incidentId: incident._id, actionId: doc._id,
    }, user.id);
    return (await this.toResponses([doc], user))[0];
  }

  // ---------- lire ----------

  async listForIncident(user: AuthUser, incidentId: string): Promise<ActionResponse[]> {
    const incident = await this.incidents.findVisible(user, incidentId);
    const docs = await this.actions.find({ incidentId: incident._id }).sort({ createdAt: 1 }).exec();
    return this.toResponses(docs, user);
  }

  /** « mine » : mes actions ; « all » : toutes (rôles qui voient tout). */
  async list(user: AuthUser, q: ListActionsQuery): Promise<ActionResponse[]> {
    const filter: FilterQuery<CorrectiveAction> = {};
    if (q.scope !== 'all' || !SEE_ALL_ROLES.includes(user.role)) filter.assigneeId = new Types.ObjectId(user.id);
    if (q.status === 'overdue') {
      filter.status = ActionStatus.Open;
      filter.dueDate = { $lte: new Date(startOfToday().getTime() - 1) };
    } else if (q.status) filter.status = q.status;
    const docs = await this.actions.find(filter).sort({ dueDate: 1 }).limit(200).exec();
    return this.toResponses(docs, user);
  }

  async get(user: AuthUser, id: string): Promise<ActionResponse> {
    const doc = await this.findVisible(user, id);
    return (await this.toResponses([doc], user))[0];
  }

  async proof(user: AuthUser, id: string) {
    const doc = await this.findVisible(user, id);
    if (!doc.proof) throw new NotFoundException('Aucune preuve pour cette action');
    const f = await this.storage.read(doc.proof.objectKey);
    return { ...f, mimeType: doc.proof.mimeType };
  }

  // ---------- réaliser ----------

  async complete(user: AuthUser, id: string, file: UploadedFileLike | undefined, note?: string): Promise<ActionResponse> {
    const doc = await this.findVisible(user, id);
    if (String(doc.assigneeId) !== user.id) throw new ForbiddenException('Seul le responsable de l’action peut la réaliser');
    if (doc.status !== ActionStatus.Open) throw new BadRequestException('Cette action est déjà réalisée');
    if (!file?.buffer?.length) throw new BadRequestException('Une photo preuve est obligatoire');
    const rule = MEDIA_RULES[MediaKind.Photo];
    const mime = sniffImage(file.buffer) ?? normalizeMime(file.mimetype, file.originalname);
    if (!EXT[mime]) throw new BadRequestException("La preuve doit être une photo (JPEG, PNG ou WebP)");
    if (file.size > rule.maxBytes) throw new BadRequestException(`Photo trop lourde (max ${rule.maxBytes / 1024 / 1024} Mo)`);

    const key = `actions/${doc._id}/proof-${randomUUID().slice(0, 8)}.${EXT[mime]}`;
    await this.storage.put(key, file.buffer);
    const old = doc.proof?.objectKey;
    const now = new Date();
    doc.proof = { objectKey: key, mimeType: mime, size: file.size };
    doc.completionNote = (note ?? '').trim().slice(0, 1000);
    doc.completedAt = now;
    doc.status = ActionStatus.Done;
    doc.history.push({ at: now, by: new Types.ObjectId(user.id), event: 'done', comment: doc.completionNote || undefined });
    await doc.save();
    if (old) await this.storage.delete(old).catch(() => undefined);

    const incident = await this.incidentModel.findById(doc.incidentId).exec();
    await this.notifications.notify([doc.createdBy], {
      kind: NotificationKind.ActionDone,
      title: `Action réalisée, à vérifier : ${doc.title}`,
      body: incident ? `${incident.reference} · preuve photo jointe` : 'Preuve photo jointe',
      incidentId: doc.incidentId, actionId: doc._id,
    }, user.id);
    return (await this.toResponses([doc], user))[0];
  }

  // ---------- vérifier ----------

  async verify(user: AuthUser, id: string, dto: VerifyActionDto): Promise<ActionResponse> {
    const doc = await this.findVisible(user, id);
    if (doc.status !== ActionStatus.Done) throw new BadRequestException('Seule une action réalisée peut être vérifiée');
    const comment = dto.comment?.trim();
    if (!dto.accepted && !comment) throw new BadRequestException('Expliquez ce qui reste à faire');
    const now = new Date();
    if (dto.accepted) {
      doc.status = ActionStatus.Verified;
      doc.verifiedAt = now;
    } else {
      doc.status = ActionStatus.Open;
      doc.completedAt = null;
      doc.overdueNotifiedAt = null;
      doc.escalatedAt = null;
    }
    doc.history.push({ at: now, by: new Types.ObjectId(user.id), event: dto.accepted ? 'verified' : 'rejected', comment });
    await doc.save();

    const incident = await this.incidentModel.findById(doc.incidentId).exec();
    await this.notifications.notify([doc.assigneeId], {
      kind: dto.accepted ? NotificationKind.ActionVerified : NotificationKind.ActionRejected,
      title: dto.accepted ? `Action validée : ${doc.title}` : `Action à reprendre : ${doc.title}`,
      body: comment ?? (incident?.reference ?? ''),
      incidentId: doc.incidentId, actionId: doc._id,
    }, user.id);

    // Toutes les actions vérifiées : l'incident part en vérification finale (responsable HSE).
    if (dto.accepted && incident && incident.status === IncidentStatus.ActionsInProgress) {
      const remaining = await this.actions.countDocuments({ incidentId: incident._id, status: { $ne: ActionStatus.Verified } }).exec();
      if (remaining === 0) {
        await this.incidents.systemTransition(incident as IncidentDocument, IncidentStatus.Verification, user.id,
          'Toutes les actions correctives sont vérifiées');
      }
    }
    return (await this.toResponses([doc], user))[0];
  }

  // ---------- retards ----------

  /** Prévient le responsable et l'auteur des actions dont l'échéance est dépassée (une seule fois). */
  async notifyOverdue(): Promise<number> {
    const late = await this.actions
      .find({ status: ActionStatus.Open, overdueNotifiedAt: null, dueDate: { $lte: new Date(startOfToday().getTime() - 1) } })
      .exec();
    for (const a of late) {
      await this.notifications.notify([a.assigneeId, a.createdBy], {
        kind: NotificationKind.ActionOverdue,
        title: `Action en retard : ${a.title}`,
        body: `Échéance dépassée le ${a.dueDate.toLocaleDateString('fr-FR')}`,
        incidentId: a.incidentId, actionId: a._id,
      });
      a.overdueNotifiedAt = new Date();
      await a.save();
    }
    await this.escalate();
    return late.length;
  }

  /** Après ESCALATE_AFTER_DAYS jours de retard (3 par défaut), le responsable HSE et les superviseurs sont alertés, une fois. */
  async escalate(): Promise<number> {
    const days = Math.max(1, Number(process.env.ESCALATE_AFTER_DAYS) || 3);
    const limit = new Date(startOfToday().getTime() - days * 86_400_000);
    const stuck = await this.actions.find({ status: ActionStatus.Open, escalatedAt: null, dueDate: { $lte: limit } }).exec();
    for (const a of stuck) {
      const incident = await this.incidentModel.findById(a.incidentId).exec();
      const assignee = (await this.users.lookup([String(a.assigneeId)])).get(String(a.assigneeId))?.fullName ?? 'le responsable';
      const late = Math.floor((startOfToday().getTime() - a.dueDate.getTime()) / 86_400_000);
      await this.notifications.notifyRoles([Role.HseManager, Role.Supervisor], {
        kind: NotificationKind.ActionEscalated,
        title: `Escalade : action en retard de ${late} jours`,
        body: `${a.title} · ${assignee}${incident ? ` · ${incident.reference}` : ''}`,
        incidentId: a.incidentId, actionId: a._id,
      });
      a.escalatedAt = new Date();
      await a.save();
    }
    return stuck.length;
  }

  /** Actions d'un incident (fiche PDF). */
  forIncident(incidentId: Types.ObjectId): Promise<ActionDocument[]> {
    return this.actions.find({ incidentId }).sort({ createdAt: 1 }).exec();
  }

  // ---------- outils ----------

  /** Visible par son responsable, son auteur et les rôles qui voient tout. */
  private async findVisible(user: AuthUser, id: string): Promise<ActionDocument> {
    const doc = isValidObjectId(id) ? await this.actions.findById(id).exec() : null;
    const mine = doc && (String(doc.assigneeId) === user.id || String(doc.createdBy) === user.id);
    if (!doc || (!mine && !SEE_ALL_ROLES.includes(user.role))) throw new NotFoundException('Action introuvable');
    return doc;
  }

  async toResponses(docs: ActionDocument[], user: AuthUser): Promise<ActionResponse[]> {
    const ids = new Set<string>();
    for (const d of docs) {
      ids.add(String(d.assigneeId));
      ids.add(String(d.createdBy));
      for (const h of d.history) ids.add(String(h.by));
    }
    const map = await this.users.lookup(ids);
    const incidentIds = [...new Set(docs.map((d) => String(d.incidentId)))];
    const incidents = new Map<string, any>();
    for (const i of await this.incidentModel.find({ _id: { $in: incidentIds.map((x) => new Types.ObjectId(x)) } }).exec()) {
      incidents.set(String(i._id), i);
    }
    const today = startOfToday();
    const manager = ACTION_MANAGER_ROLES.includes(user.role);
    return docs.map((d) => {
      const i = incidents.get(String(d.incidentId));
      return {
        id: String(d._id),
        incident: {
          id: String(d.incidentId),
          reference: i?.reference ?? '',
          title: i?.title ?? '',
          place: i?.place ?? '',
          siteName: this.sites.name(i?.siteId ? String(i.siteId) : null),
          severity: i?.severity ?? 'medium',
        },
        title: d.title,
        description: d.description ?? '',
        assignee: userRef(map, d.assigneeId),
        createdBy: userRef(map, d.createdBy),
        dueDate: d.dueDate,
        status: d.status,
        overdue: d.status === ActionStatus.Open && d.dueDate < today,
        fromAi: !!d.fromAi,
        completionNote: d.completionNote ?? '',
        proofUrl: d.proof ? `/actions/${d._id}/proof` : null,
        completedAt: d.completedAt ?? null,
        verifiedAt: d.verifiedAt ?? null,
        createdAt: (d as any).createdAt,
        history: (d.history ?? []).map((h) => ({ at: h.at, by: userRef(map, h.by), event: h.event, comment: h.comment })),
        canComplete: d.status === ActionStatus.Open && String(d.assigneeId) === user.id,
        canVerify: d.status === ActionStatus.Done && manager,
      };
    });
  }
}
