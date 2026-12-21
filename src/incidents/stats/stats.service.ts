import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';
import { AuthUser } from '../../common/decorators';
import { SitesService } from '../../sites/sites.service';
import { ActionStatus, CorrectiveAction } from '../actions/action.schema';
import { IncidentStatus, IncidentType, SEE_ALL_ROLES, Severity } from '../incident.enums';
import { Incident } from '../incident.schema';

export interface StatsQuery {
  /** Nombre de mois couverts (mois en cours compris), 1 à 24. */
  months?: number;
  siteId?: string;
  /** Un mois précis, « AAAA-MM » (synthèse mensuelle) ; remplace months. */
  month?: string;
}

export interface MonthPoint {
  month: string; // 2026-07
  label: string; // juil. 26
  total: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  closed: number;
}

export interface StatsOverview {
  period: { from: string; to: string; months: number };
  kpis: {
    total: number;
    open: number;
    critical: number;
    closed: number;
    toValidate: number;
    /** Délai moyen entre l'envoi et la clôture, en jours. */
    avgCloseDays: number | null;
    /** Délai moyen entre l'envoi et la validation, en heures. */
    avgValidationHours: number | null;
    /** Part des rapports dont au moins un champ proposé par l'IA a été gardé. */
    aiAcceptancePct: number | null;
    actions: { total: number; open: number; done: number; verified: number; late: number; latePct: number | null; avgCompleteDays: number | null };
  };
  trend: MonthPoint[];
  byType: { type: IncidentType; count: number }[];
  bySeverity: { severity: Severity; count: number }[];
  byStatus: { status: IncidentStatus; count: number }[];
  bySite: { siteId: string | null; siteName: string | null; total: number; open: number }[];
  topDetections: { label: string; count: number }[];
}

const MONTHS_FR = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const OPEN = [IncidentStatus.Submitted, IncidentStatus.Returned, IncidentStatus.Approved, IncidentStatus.ActionsInProgress, IncidentStatus.Verification];
const DAY = 86_400_000;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);
const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

/** Indicateurs HSE pour le tableau de bord (calculés à la volée : volume d'un PFE). */
@Injectable()
export class StatsService {
  constructor(
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    @InjectModel(CorrectiveAction.name) private readonly actions: Model<CorrectiveAction>,
    private readonly sites: SitesService,
  ) {}

  async overview(user: AuthUser, q: StatsQuery = {}): Promise<StatsOverview> {
    let months = Math.min(Math.max(Math.trunc(q.months ?? 6), 1), 24);
    let now = new Date();
    let from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
    let until: Date | null = null;
    const m = q.month && /^(\d{4})-(\d{2})$/.exec(q.month);
    if (m) {
      months = 1;
      from = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
      until = new Date(Date.UTC(Number(m[1]), Number(m[2]), 1));
      now = new Date(until.getTime() - 1);
    }

    const filter: FilterQuery<Incident> = { status: { $ne: IncidentStatus.Draft }, occurredAt: until ? { $gte: from, $lt: until } : { $gte: from } };
    if (!SEE_ALL_ROLES.includes(user.role)) filter.reporterId = new Types.ObjectId(user.id);
    if (q.siteId) filter.siteId = new Types.ObjectId(q.siteId);
    const docs = (await this.incidents.find(filter).exec()) as any[];

    // Tendance mois par mois (mois vides compris).
    const trend: MonthPoint[] = [];
    for (let k = 0; k < months; k++) {
      const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + k, 1));
      trend.push({ month: monthKey(d), label: `${MONTHS_FR[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`, total: 0, critical: 0, high: 0, medium: 0, low: 0, closed: 0 });
    }
    const byMonth = new Map(trend.map((t) => [t.month, t]));
    const count = <K extends string>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);
    const types = new Map<IncidentType, number>();
    const severities = new Map<Severity, number>();
    const statuses = new Map<IncidentStatus, number>();
    const detections = new Map<string, number>();
    const sites = new Map<string, { siteId: string | null; siteName: string | null; total: number; open: number }>();
    const closeDays: number[] = [];
    const validationHours: number[] = [];
    let aiUsed = 0;
    let aiDone = 0;

    for (const d of docs) {
      const point = byMonth.get(monthKey(new Date(d.occurredAt)));
      if (point) {
        point.total++;
        point[d.severity as Severity]++;
        if (d.status === IncidentStatus.Closed) point.closed++;
      }
      count(types, d.type);
      count(severities, d.severity);
      count(statuses, d.status);
      const key = d.siteId ? String(d.siteId) : 'none';
      const s = sites.get(key) ?? { siteId: d.siteId ? key : null, siteName: this.sites.name(d.siteId ? key : null), total: 0, open: 0 };
      s.total++;
      if (OPEN.includes(d.status)) s.open++;
      sites.set(key, s);

      const history: any[] = d.history ?? [];
      const submitted = history.find((h) => h.to === IncidentStatus.Submitted)?.at;
      const approved = history.find((h) => h.to === IncidentStatus.Approved)?.at;
      const closed = [...history].reverse().find((h) => h.to === IncidentStatus.Closed)?.at;
      if (submitted && closed) closeDays.push((+new Date(closed) - +new Date(submitted)) / DAY);
      if (submitted && approved) validationHours.push((+new Date(approved) - +new Date(submitted)) / 3_600_000);

      const ai = d.aiDraft;
      if (ai?.status === 'done') {
        aiDone++;
        if ((ai.acceptedFields ?? []).length) aiUsed++;
        for (const det of new Set<string>((ai.detections ?? []).map((x: any) => x.label))) count(detections, det);
      }
    }

    // Actions correctives des incidents de la période.
    const actions = docs.length
      ? ((await this.actions.find({ incidentId: { $in: docs.map((d) => d._id) } }).exec()) as any[])
      : [];
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const late = actions.filter((a) => a.status === ActionStatus.Open && new Date(a.dueDate) < today).length;
    const completeDays = actions
      .filter((a) => a.completedAt)
      .map((a) => (+new Date(a.completedAt) - +new Date(a.history?.[0]?.at ?? a.createdAt ?? a.completedAt)) / DAY);

    const sorted = <K>(m: Map<K, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]);
    return {
      period: { from: from.toISOString(), to: now.toISOString(), months },
      kpis: {
        total: docs.length,
        open: docs.filter((d) => OPEN.includes(d.status)).length,
        critical: docs.filter((d) => d.severity === Severity.Critical).length,
        closed: statuses.get(IncidentStatus.Closed) ?? 0,
        toValidate: statuses.get(IncidentStatus.Submitted) ?? 0,
        avgCloseDays: round1(avg(closeDays)),
        avgValidationHours: round1(avg(validationHours)),
        aiAcceptancePct: aiDone ? Math.round((aiUsed / aiDone) * 100) : null,
        actions: {
          total: actions.length,
          open: actions.filter((a) => a.status === ActionStatus.Open).length,
          done: actions.filter((a) => a.status === ActionStatus.Done).length,
          verified: actions.filter((a) => a.status === ActionStatus.Verified).length,
          late,
          latePct: actions.length ? Math.round((late / actions.length) * 100) : null,
          avgCompleteDays: round1(avg(completeDays)),
        },
      },
      trend,
      byType: sorted(types).map(([type, n]) => ({ type, count: n })),
      bySeverity: Object.values(Severity).map((severity) => ({ severity, count: severities.get(severity) ?? 0 })),
      byStatus: sorted(statuses).map(([status, n]) => ({ status, count: n })),
      bySite: [...sites.values()].sort((a, b) => b.total - a.total).slice(0, 10),
      topDetections: sorted(detections).slice(0, 8).map(([label, n]) => ({ label, count: n })),
    };
  }
}
