import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { AccountsService } from '../auth/accounts.service';
import { Role } from '../common/role.enum';
import { ActionStatus, CorrectiveAction } from '../incidents/actions/action.schema';
import { Incident } from '../incidents/incident.schema';
import { Inspection, InspectionSchedule, InspectionStatus } from '../inspections/inspection.schema';
import { NotificationKind } from '../notifications/notification.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { Permit, PermitStatus as S } from '../permits/permit.schema';
import { IssueStatus, PpeIssue } from '../ppe/ppe.schema';
import { isUsable, UserDocument, userSiteIds } from '../users/user.schema';
import { UsersService } from '../users/users.service';

/** Ce que laisse une personne dont on supprime le compte. */
export interface Departure {
  /** Rapports qui garderont son nom. */
  reports: number;
  /** À confier à quelqu'un d'autre. */
  actions: number;
  inspections: number;
  schedules: number;
  /** Permis dont elle est responsable : à clore ou annuler avant. */
  permits: { id: string; reference: string; title: string }[];
  /** EPI encore à son nom, à récupérer. */
  ppe: number;
  /** Personnes qui peuvent reprendre son travail ; d'abord celles qui sont sur les mêmes sites. */
  successors: { id: string; fullName: string; role: Role; sameSites: boolean }[];
}

/** Rôles qui peuvent recevoir une action corrective ou une inspection. */
const CAN_TAKE_OVER = [Role.Inspector, Role.Supervisor, Role.HseManager];
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** Suppression d'un compte sans perdre de travail : rien ne reste confié à quelqu'un qui n'est plus là. */
@Injectable()
export class DeparturesService {
  constructor(
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    @InjectModel(CorrectiveAction.name) private readonly actions: Model<CorrectiveAction>,
    @InjectModel(Inspection.name) private readonly inspections: Model<Inspection>,
    @InjectModel(InspectionSchedule.name) private readonly schedules: Model<InspectionSchedule>,
    @InjectModel(Permit.name) private readonly permits: Model<Permit>,
    @InjectModel(PpeIssue.name) private readonly ppe: Model<PpeIssue>,
    private readonly users: UsersService,
    private readonly accounts: AccountsService,
    private readonly notifications: NotificationsService,
  ) {}

  private async work(id: Types.ObjectId) {
    const [actions, inspections, schedules] = await Promise.all([
      this.actions.find({ assigneeId: id, status: ActionStatus.Open }).exec(),
      this.inspections.find({ assigneeId: id, status: InspectionStatus.Planned }).exec(),
      this.schedules.find({ assigneeId: id, active: true }).exec(),
    ]);
    return { actions, inspections, schedules };
  }

  private livePermits(id: Types.ObjectId) {
    const filter: FilterQuery<Permit> = {
      holderId: id,
      $or: [{ status: { $in: [S.Requested, S.HseReview, S.Approved, S.Active, S.Suspended] } }, { status: S.Expired, startedAt: { $ne: null } }],
    };
    return this.permits.find(filter).exec();
  }

  async preview(id: string): Promise<Departure> {
    const user = await this.users.get(id);
    const uid = user._id;
    const [{ actions, inspections, schedules }, permits, reports, held, all] = await Promise.all([
      this.work(uid), this.livePermits(uid),
      this.incidents.countDocuments({ reporterId: uid }).exec(),
      this.ppe.countDocuments({ holderId: uid, status: { $in: [IssueStatus.Given, IssueStatus.Held] } }).exec(),
      this.users.list(),
    ]);
    const incidents = actions.length ? await this.incidents.find({ _id: { $in: actions.map((a) => a.incidentId) } }).exec() : [];
    const sites = new Set([...incidents, ...inspections, ...schedules].map((d) => d.siteId).filter(Boolean).map(String));
    const covers = (u: UserDocument) => u.role === Role.HseManager || [...sites].every((s) => userSiteIds(u).includes(s));
    return {
      reports, actions: actions.length, inspections: inspections.length, schedules: schedules.length, ppe: held,
      permits: permits.map((p) => ({ id: String(p._id), reference: p.reference, title: p.title })),
      successors: all.filter((u) => this.canTakeOver(u, id))
        .map((u) => ({ id: String(u._id), fullName: u.fullName, role: u.role, sameSites: covers(u) }))
        .sort((a, b) => Number(b.sameSites) - Number(a.sameSites) || a.fullName.localeCompare(b.fullName, 'fr')),
    };
  }

  private canTakeOver = (u: UserDocument, leaving: string) => String(u._id) !== leaving && isUsable(u) && CAN_TAKE_OVER.includes(u.role);

  /** Transmet le travail en cours, puis ferme et supprime le compte. */
  async remove(adminId: string, id: string, successorId?: string): Promise<void> {
    if (id === adminId) throw new BadRequestException('Vous ne pouvez pas supprimer votre propre compte.');
    const user = await this.users.get(id);
    const permits = await this.livePermits(user._id);
    if (permits.length) throw new ConflictException(`Permis encore en cours à son nom : ${permits.map((p) => p.reference).join(', ')}. Terminez-les ou annulez-les d’abord.`);
    const work = await this.work(user._id);
    const count = work.actions.length + work.inspections.length + work.schedules.length;
    if (count) {
      const next = successorId && isValidObjectId(successorId) ? await this.users.findById(successorId) : null;
      if (!next || !this.canTakeOver(next, id)) throw new ConflictException('Choisissez la personne qui reprend ses actions et ses inspections.');
      await this.handOver(work, user, next, new Types.ObjectId(adminId));
    }
    await this.accounts.remove(user);
    await this.notifications.forget(id);
  }

  private async handOver(work: Awaited<ReturnType<DeparturesService['work']>>, from: UserDocument, to: UserDocument, by: Types.ObjectId) {
    const at = new Date();
    for (const a of work.actions) {
      a.assigneeId = to._id;
      a.history.push({ at, by, event: 'reassigned', comment: `Compte de ${from.fullName} supprimé` });
      await a.save();
    }
    for (const i of work.inspections) {
      i.assigneeId = to._id;
      i.reminderSentAt = null; // le rappel de la veille n'a prévenu que l'ancien responsable
      await i.save();
    }
    for (const s of work.schedules) {
      s.assigneeId = to._id;
      await s.save();
    }
    const [action] = work.actions, [inspection] = work.inspections;
    if (action) {
      await this.notifications.notify([to._id], {
        kind: NotificationKind.ActionAssigned, incidentId: action.incidentId, actionId: action._id,
        title: work.actions.length > 1 ? `${work.actions.length} actions vous sont confiées` : `Action à réaliser : ${action.title}`,
        body: `Vous remplacez ${from.fullName}`,
      });
    }
    if (inspection || work.schedules.length) {
      const n = work.inspections.length, s = work.schedules.length;
      await this.notifications.notify([to._id], {
        kind: NotificationKind.InspectionAssigned, targetId: inspection?._id ?? null,
        title: [n && plural(n, 'inspection', 'inspections'), s && plural(s, 'récurrence', 'récurrences')].filter(Boolean).join(' et ') + (n + s > 1 ? ' vous sont confiées' : ' vous est confiée'),
        body: `Vous remplacez ${from.fullName}`,
      });
    }
  }
}
