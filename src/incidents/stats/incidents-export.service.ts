import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import ExcelJS from 'exceljs';
import { Model } from 'mongoose';
import { AuthUser } from '../../common/decorators';
import { SitesService } from '../../sites/sites.service';
import { UsersService } from '../../users/users.service';
import { CorrectiveAction } from '../actions/action.schema';
import { ListIncidentsQuery } from '../dto/incident.dto';
import { IncidentStatus } from '../incident.enums';
import { IncidentsService } from '../incidents.service';
import { ACTION_STATUS_LABELS, SEVERITY_LABELS, STATUS_LABELS, TYPE_LABELS } from '../labels';

const BRAND = 'FF0B3C49';
const SEV_FILL: Record<string, string> = { low: 'FFDCFCE7', medium: 'FFFEF3C7', high: 'FFFFEDD5', critical: 'FFFFE4E6' };

/** Export Excel de la liste des incidents (avec les filtres de la page) et de leurs actions correctives. */
@Injectable()
export class IncidentsExportService {
  constructor(
    private readonly incidents: IncidentsService,
    @InjectModel(CorrectiveAction.name) private readonly actions: Model<CorrectiveAction>,
    private readonly users: UsersService,
    private readonly sites: SitesService,
  ) {}

  async xlsx(user: AuthUser, q: ListIncidentsQuery): Promise<{ buffer: Buffer; filename: string }> {
    const docs = (await this.incidents.findAllFor(user, q)).filter((d) => d.status !== IncidentStatus.Draft || q.status);
    const actions = docs.length ? await this.actions.find({ incidentId: { $in: docs.map((d) => d._id) } }).exec() : [];
    const userIds = new Set<string>();
    for (const d of docs) userIds.add(String(d.reporterId));
    for (const a of actions) userIds.add(String(a.assigneeId));
    const names = await this.users.lookup(userIds);
    const name = (id: unknown) => names.get(String(id))?.fullName ?? '';
    const byIncident = new Map<string, typeof actions>();
    for (const a of actions) byIncident.set(String(a.incidentId), [...(byIncident.get(String(a.incidentId)) ?? []), a]);
    const refOf = new Map(docs.map((d) => [String(d._id), d.reference]));

    const wb = new ExcelJS.Workbook();
    wb.creator = 'DerrickSafe - ETAP';
    wb.created = new Date();

    const ws = wb.addWorksheet('Incidents', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: 'Référence', key: 'ref', width: 16 },
      { header: "Date de l'incident", key: 'date', width: 18, style: { numFmt: 'dd/mm/yyyy hh:mm' } },
      { header: 'Titre', key: 'title', width: 42 },
      { header: 'Type', key: 'type', width: 18 },
      { header: 'Gravité', key: 'severity', width: 12 },
      { header: 'Statut', key: 'status', width: 18 },
      { header: 'Site', key: 'site', width: 30 },
      { header: 'Zone', key: 'zone', width: 22 },
      { header: 'Lieu', key: 'place', width: 28 },
      { header: 'Déclarant', key: 'reporter', width: 20 },
      { header: 'Score de risque', key: 'score', width: 15 },
      { header: 'Actions', key: 'actions', width: 10 },
      { header: 'Actions ouvertes', key: 'openActions', width: 16 },
      { header: 'Clôturé le', key: 'closedAt', width: 18, style: { numFmt: 'dd/mm/yyyy' } },
      { header: 'Température (°C)', key: 'temp', width: 16 },
      { header: 'Rafales (km/h)', key: 'gust', width: 15 },
      { header: 'Latitude', key: 'lat', width: 11 },
      { header: 'Longitude', key: 'lng', width: 11 },
    ];
    for (const d of docs) {
      const acts = byIncident.get(String(d._id)) ?? [];
      const closed = [...(d.history ?? [])].reverse().find((h) => h.to === IncidentStatus.Closed);
      const coords = (d as any).location?.coordinates as number[] | undefined;
      const row = ws.addRow({
        ref: d.reference,
        date: d.occurredAt,
        title: d.title,
        type: TYPE_LABELS[d.type],
        severity: SEVERITY_LABELS[d.severity],
        status: STATUS_LABELS[d.status],
        site: this.sites.name(d.siteId ? String(d.siteId) : null) ?? '',
        zone: this.sites.zoneName(d.zoneId) ?? '',
        place: d.place ?? '',
        reporter: name(d.reporterId),
        score: (d as any).aiDraft?.riskScore ?? null,
        actions: acts.length,
        openActions: acts.filter((a) => a.status === 'open').length,
        closedAt: closed?.at ?? null,
        temp: d.weather?.temp ?? null,
        gust: d.weather?.gust ?? null,
        lat: coords?.[1] ?? null,
        lng: coords?.[0] ?? null,
      });
      row.getCell('severity').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SEV_FILL[d.severity] } };
    }
    this.header(ws);
    ws.autoFilter = { from: 'A1', to: { row: 1, column: ws.columns.length } };

    const wa = wb.addWorksheet('Actions correctives', { views: [{ state: 'frozen', ySplit: 1 }] });
    wa.columns = [
      { header: 'Incident', key: 'ref', width: 16 },
      { header: 'Action', key: 'title', width: 48 },
      { header: 'Responsable', key: 'assignee', width: 22 },
      { header: 'Échéance', key: 'due', width: 13, style: { numFmt: 'dd/mm/yyyy' } },
      { header: 'Statut', key: 'status', width: 13 },
      { header: 'En retard', key: 'late', width: 11 },
      { header: "Proposée par l'IA", key: 'ai', width: 17 },
      { header: 'Réalisée le', key: 'done', width: 13, style: { numFmt: 'dd/mm/yyyy' } },
      { header: 'Vérifiée le', key: 'verified', width: 13, style: { numFmt: 'dd/mm/yyyy' } },
      { header: 'Note', key: 'note', width: 40 },
    ];
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    for (const a of actions) {
      const late = a.status === 'open' && a.dueDate < today;
      const row = wa.addRow({
        ref: refOf.get(String(a.incidentId)) ?? '',
        title: a.title,
        assignee: name(a.assigneeId),
        due: a.dueDate,
        status: ACTION_STATUS_LABELS[a.status],
        late: late ? 'Oui' : 'Non',
        ai: a.fromAi ? 'Oui' : 'Non',
        done: a.completedAt,
        verified: a.verifiedAt,
        note: a.completionNote ?? '',
      });
      if (late) row.getCell('late').font = { bold: true, color: { argb: 'FFD7263D' } };
    }
    this.header(wa);
    if (actions.length) wa.autoFilter = { from: 'A1', to: { row: 1, column: wa.columns.length } };

    const stamp = new Date().toISOString().slice(0, 10);
    return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `derricksafe-incidents-${stamp}.xlsx` };
  }

  private header(ws: ExcelJS.Worksheet) {
    const h = ws.getRow(1);
    h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
    h.alignment = { vertical: 'middle' };
    h.height = 22;
  }
}
