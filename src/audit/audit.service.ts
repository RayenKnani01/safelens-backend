import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { UsersService } from '../users/users.service';
import { userRef, UserRef } from '../users/users.lookup';
import { AuditEntry } from './audit.schema';

export interface AuditQuery {
  userId?: string;
  entity?: string;
  entityId?: string;
  action?: string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}

export interface AuditResponse {
  id: string;
  at: Date;
  user: UserRef | null;
  role: string;
  action: string;
  method: string;
  path: string;
  entity: string;
  entityId: string;
  details: Record<string, unknown>;
  status: number;
}

/** Champs du corps de requête qu'on peut garder dans le journal (jamais de mot de passe, jeton ou contenu libre long). */
const SAFE_KEYS = ['to', 'accepted', 'status', 'role', 'isActive', 'severity', 'type', 'siteId', 'siteIds', 'maxSitesPerUser', 'assigneeId', 'dueDate', 'fields', 'month', 'templateId', 'language', 'signupEnabled', 'allowedEmailDomains'];

@Injectable()
export class AuditService {
  private readonly log = new Logger(AuditService.name);

  constructor(
    @InjectModel(AuditEntry.name) private readonly entries: Model<AuditEntry>,
    private readonly users: UsersService,
  ) {}

  /** Enregistre une action ; ne fait jamais échouer la requête. */
  async record(e: Omit<AuditEntry, 'at' | 'details'> & { details?: Record<string, unknown>; body?: unknown }): Promise<void> {
    try {
      const details: Record<string, unknown> = { ...(e.details ?? {}) };
      if (e.body && typeof e.body === 'object') {
        for (const k of SAFE_KEYS) {
          const v = (e.body as Record<string, unknown>)[k];
          if (v !== undefined && (typeof v !== 'string' || v.length <= 80)) details[k] = v;
        }
        const title = (e.body as Record<string, unknown>).title;
        if (typeof title === 'string') details.title = title.slice(0, 80);
      }
      await this.entries.create({
        at: new Date(),
        userId: e.userId,
        role: e.role,
        action: e.action,
        method: e.method,
        path: e.path,
        entity: e.entity,
        entityId: e.entityId,
        details,
        status: e.status,
        ip: e.ip,
      });
    } catch (err) {
      this.log.warn(`Journal d'audit : ${(err as Error).message}`);
    }
  }

  async list(q: AuditQuery): Promise<{ items: AuditResponse[]; total: number; page: number; limit: number }> {
    const filter: FilterQuery<AuditEntry> = {};
    if (q.userId && isValidObjectId(q.userId)) filter.userId = new Types.ObjectId(q.userId);
    if (q.entity) filter.entity = q.entity;
    if (q.entityId) filter.entityId = q.entityId;
    if (q.action) filter.action = q.action;
    if (q.from || q.to) {
      filter.at = {};
      if (q.from) filter.at.$gte = new Date(q.from);
      if (q.to) filter.at.$lte = new Date(q.to);
    }
    const page = Math.max(1, Number(q.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
    const [docs, total] = await Promise.all([
      this.entries.find(filter).sort({ at: -1 }).skip((page - 1) * limit).limit(limit).exec(),
      this.entries.countDocuments(filter).exec(),
    ]);
    const map = await this.users.lookup(docs.map((d) => String(d.userId)).filter((x) => x !== 'null'));
    return {
      items: docs.map((d) => ({
        id: String(d._id), at: d.at, user: d.userId ? userRef(map, d.userId) : null, role: d.role, action: d.action,
        method: d.method, path: d.path, entity: d.entity, entityId: d.entityId, details: d.details ?? {}, status: d.status,
      })),
      total, page, limit,
    };
  }
}
