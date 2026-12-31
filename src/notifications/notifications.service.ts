import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { Role } from '../common/role.enum';
import { LiveHub, LiveTopic } from '../live/live.hub';
import { UsersService } from '../users/users.service';
import { Notification, NotificationKind } from './notification.schema';
import { PhoneAlertsService } from './phone-alerts.service';

export interface NotificationResponse {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  incidentId: string | null;
  actionId: string | null;
  targetId: string | null;
  read: boolean;
  createdAt: Date;
}

export interface NotifyInput {
  kind: NotificationKind;
  title: string;
  body?: string;
  incidentId?: Types.ObjectId | string | null;
  actionId?: Types.ObjectId | string | null;
  targetId?: Types.ObjectId | string | null;
}

const toId = (v: Types.ObjectId | string | null | undefined) => (v ? new Types.ObjectId(String(v)) : null);

@Injectable()
export class NotificationsService {
  private readonly log = new Logger(NotificationsService.name);

  constructor(
    @InjectModel(Notification.name) private readonly notifications: Model<Notification>,
    private readonly users: UsersService,
    private readonly phones: PhoneAlertsService,
    private readonly live: LiveHub,
  ) {}

  /** Notifie des utilisateurs (sauf l'auteur de l'action). Ne fait jamais échouer l'action métier. */
  async notify(userIds: Iterable<string | Types.ObjectId | null | undefined>, n: NotifyInput, exceptUserId?: string) {
    const ids = [...new Set([...userIds].filter(Boolean).map(String))].filter((id) => id !== exceptUserId && isValidObjectId(id));
    try {
      // Tous en même temps : pendant une urgence, le dernier prévenu n'attend pas les autres.
      await Promise.all(ids.map((id) => this.notifications.create({
        userId: new Types.ObjectId(id), kind: n.kind, title: n.title, body: n.body ?? '',
        incidentId: toId(n.incidentId), actionId: toId(n.actionId), targetId: toId(n.targetId), readAt: null,
      })));
      this.live.changed(liveTopics(n.kind), ids); // y compris quand personne n'a cliqué : relances, météo, échéances
      void this.phones.send(ids, n.kind); // en parallèle : l'action de l'utilisateur n'attend pas ntfy
    } catch (e) {
      this.log.warn(`Notification non enregistrée : ${(e as Error).message}`);
    }
  }

  /** Notifie tous les utilisateurs actifs de ces rôles. */
  async notifyRoles(roles: Role[], n: NotifyInput, exceptUserId?: string) {
    const ids: string[] = [];
    for (const role of roles) {
      for (const u of await this.users.list(role)) if (u.isActive !== false) ids.push(String(u._id));
    }
    await this.notify(ids, n, exceptUserId);
  }

  /** Superviseurs affectés au site ; tous, si aucun ne l'est. */
  async notifySite(siteId: unknown, n: NotifyInput, exceptUserId?: string) {
    const all = (await this.users.list(Role.Supervisor)).filter((u) => u.isActive !== false);
    const local = all.filter((u) => (u.siteIds ?? []).some((s) => String(s) === String(siteId)));
    await this.notify((local.length ? local : all).map((u) => u._id), n, exceptUserId);
  }

  async list(userId: string, limit = 50): Promise<{ items: NotificationResponse[]; unread: number }> {
    const uid = new Types.ObjectId(userId);
    const docs = await this.notifications.find({ userId: uid }).sort({ createdAt: -1 }).limit(limit).exec();
    const unread = await this.notifications.countDocuments({ userId: uid, readAt: null }).exec();
    return { items: docs.map(toResponse), unread };
  }

  async markRead(userId: string, id: string): Promise<void> {
    const doc = isValidObjectId(id) ? await this.notifications.findById(id).exec() : null;
    if (!doc || String(doc.userId) !== userId) throw new NotFoundException('Notification introuvable');
    if (!doc.readAt) {
      doc.readAt = new Date();
      await doc.save();
    }
  }

  /** Compte supprimé : ses notifications et son canal de téléphone disparaissent. */
  async forget(userId: string): Promise<void> {
    await this.notifications.deleteMany({ userId: new Types.ObjectId(userId) }).exec();
    await this.phones.forget(userId);
  }

  async markAllRead(userId: string): Promise<number> {
    const docs = await this.notifications.find({ userId: new Types.ObjectId(userId), readAt: null }).exec();
    for (const d of docs) {
      d.readAt = new Date();
      await d.save();
    }
    return docs.length;
  }
}

function toResponse(d: any): NotificationResponse {
  return {
    id: String(d._id),
    kind: d.kind,
    title: d.title,
    body: d.body ?? '',
    incidentId: d.incidentId ? String(d.incidentId) : null,
    actionId: d.actionId ? String(d.actionId) : null,
    targetId: d.targetId ? String(d.targetId) : null,
    read: !!d.readAt,
    createdAt: d.createdAt,
  };
}

/** Une notification annonce un changement : la liste et l'écran concerné se relisent. */
function liveTopics(kind: NotificationKind): LiveTopic[] {
  const k = String(kind);
  const about: LiveTopic | null = k.startsWith('emergency') ? 'emergencies' : k.startsWith('permit') ? 'permits' : k.startsWith('inspection') ? 'inspections' : k.startsWith('ppe') ? 'ppe'
    : k.startsWith('action') ? 'actions' : k.startsWith('incident') ? 'incidents' : k.startsWith('weather') ? 'weather' : k.startsWith('account') ? 'users' : null;
  return about ? ['notifications', about] : ['notifications'];
}
