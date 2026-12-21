import { Injectable, Logger } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { AuthUser } from '../../common/decorators';
import { StorageService } from '../../storage/storage.service';
import { ActionStatus } from '../actions/action.schema';
import { ActionsService } from '../actions/actions.service';
import { severityFromScore } from '../ai/risk-matrix';
import { IncidentStatus, IncidentType, Severity } from '../incident.enums';
import { IncidentsService } from '../incidents.service';
import { MediaKind } from '../media/media.types';

const TYPE: Record<IncidentType, string> = {
  ppe: 'EPI manquant', fire: 'Incendie', smoke: 'Fumée', leak: 'Fuite', spill: 'Déversement', fall: 'Chute / hauteur',
  electrical: 'Électrique', near_miss: 'Presque-accident', other: 'Autre',
};
const SEVERITY: Record<Severity, string> = { low: 'Faible', medium: 'Moyenne', high: 'Élevée', critical: 'Critique' };
const STATUS: Record<IncidentStatus, string> = {
  draft: 'Brouillon', submitted: 'À valider', returned: 'Renvoyé', approved: 'Validé',
  actions_in_progress: 'Actions en cours', verification: 'En vérification', closed: 'Clôturé',
};
const ACTION_STATUS: Record<ActionStatus, string> = { open: 'À faire', done: 'Réalisée', verified: 'Vérifiée' };
const DETECTION: Record<string, string> = {
  person: 'personne', helmet: 'casque', no_helmet: 'sans casque', vest: 'gilet', no_vest: 'sans gilet', fire: 'feu', smoke: 'fumée',
};
const SEV_COLOR: Record<Severity, string> = { low: '#2E9E6B', medium: '#E0A100', high: '#F06A1D', critical: '#D7263D' };
const BRAND = '#5B3FD9';
const INK = '#1C1B29';
const MUTED = '#6B6A80';

/** Helvetica (polices PDF standard) : caractères latins seulement. */
const latin = (s: string | null | undefined) =>
  (s ?? '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\u00FF€]/g, '');
const fmtDate = (d?: Date | string | null) =>
  d ? new Date(d).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Tunis' }) : '-';
const fmtDay = (d?: Date | string | null) => (d ? new Date(d).toLocaleDateString('fr-FR', { timeZone: 'Africa/Tunis' }) : '-');

/** Fiche d'incident officielle en PDF : informations, analyse IA, matrice de risque, photos, actions, historique. */
@Injectable()
export class IncidentPdfService {
  private readonly log = new Logger(IncidentPdfService.name);

  constructor(
    private readonly incidents: IncidentsService,
    private readonly actions: ActionsService,
    private readonly storage: StorageService,
  ) {}

  async render(user: AuthUser, id: string): Promise<{ buffer: Buffer; filename: string }> {
    const doc = await this.incidents.findVisible(user, id);
    const i = this.incidents.toResponse(doc, await this.incidents.lookupUsers([doc]), user);
    const actions = await this.actions.toResponses(await this.actions.forIncident(doc._id), user);

    const pdf = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: `${i.reference} - ${latin(i.title)}`, Author: 'SafeLens - ETAP' } });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => pdf.on('end', () => resolve(Buffer.concat(chunks))));
    const W = pdf.page.width - 96;

    // En-tête
    pdf.rect(0, 0, pdf.page.width, 92).fill(BRAND);
    pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(20).text("Fiche d'incident HSE", 48, 26);
    pdf.font('Helvetica').fontSize(10).text(`SafeLens · ETAP · ${i.reference}`, 48, 54);
    pdf.text(`Éditée le ${fmtDate(new Date())}`, 48, 54, { width: W, align: 'right' });
    pdf.y = 112;

    pdf.fillColor(INK).font('Helvetica-Bold').fontSize(16).text(latin(i.title) || '(sans titre)', 48, pdf.y, { width: W });
    pdf.moveDown(0.4);
    this.badge(pdf, `Gravité : ${SEVERITY[i.severity]}`, SEV_COLOR[i.severity]);
    pdf.moveDown(0.8);

    // Informations
    const facts: [string, string][] = [
      ['Type', TYPE[i.type]], ['Statut', STATUS[i.status]],
      ['Site', latin(i.siteName) || '-'], ['Lieu', latin(i.place) || '-'],
      ["Date de l'incident", fmtDate(i.occurredAt)], ['Déclarant', latin(i.reporter?.fullName) || '-'],
      ['Position GPS', i.location ? `${i.location.lat.toFixed(5)}, ${i.location.lng.toFixed(5)}` : '-'],
      ['Créé le', fmtDate(i.createdAt)],
    ];
    this.grid(pdf, facts, W);

    this.section(pdf, 'Description');
    pdf.fillColor(INK).font('Helvetica').fontSize(10.5).text(latin(i.description) || 'Aucune description.', { width: W, lineGap: 2 });

    // Analyse IA et matrice de risque
    const p = i.aiDraft.proposal as Record<string, any> | null;
    if (i.aiDraft.status === 'done' && p) {
      this.section(pdf, 'Évaluation du risque (analyse IA relue par le déclarant)');
      const top = pdf.y;
      this.matrix(pdf, 48, top, Number(p.probability) || 0, Number(p.consequence) || 0);
      const x = 48 + 6 * 26 + 24;
      pdf.fillColor(INK).font('Helvetica-Bold').fontSize(11)
        .text(`Score ${i.aiDraft.riskScore ?? '-'} / 25  ->  ${i.aiDraft.suggestedSeverity ? SEVERITY[i.aiDraft.suggestedSeverity as Severity] : '-'}`, x, top, { width: W - (x - 48) });
      pdf.font('Helvetica').fontSize(9.5).fillColor(MUTED);
      if (p.risk_justification) pdf.text(latin(p.risk_justification), { width: W - (x - 48) }).moveDown(0.3);
      if (i.aiDraft.riskReason) pdf.text(latin(i.aiDraft.riskReason), { width: W - (x - 48) }).moveDown(0.3);
      const labels = [...new Set(i.aiDraft.detections.map((d) => DETECTION[d.label] ?? d.label))];
      if (labels.length) pdf.fillColor(INK).text(`Détecté sur les photos : ${labels.join(', ')}`, { width: W - (x - 48) });
      pdf.y = Math.max(pdf.y, top + 6 * 26 + 8);
      pdf.x = 48;
      const hazards: string[] = p.hazards ?? [];
      if (hazards.length) this.bullets(pdf, 'Dangers identifiés', hazards, W);
    }

    // Photos
    const photos = (doc.media ?? []).filter((m) => m.kind === MediaKind.Photo && m.mimeType !== 'image/webp').slice(0, 4);
    if (photos.length) {
      const w = (W - 12) / 2, h = w * 0.66;
      this.room(pdf, h + 80); // le titre ne reste pas seul en bas de page
      this.section(pdf, 'Photos');
      let col = 0;
      for (const m of photos) {
        if (col === 0) this.room(pdf, h + 10);
        const y = pdf.y;
        try {
          const buf = await this.storage.readBuffer(m.objectKey);
          pdf.image(buf, 48 + col * (w + 12), y, { fit: [w, h], align: 'center', valign: 'center' });
        } catch (e) {
          this.log.warn(`Photo illisible pour le PDF : ${(e as Error).message}`);
        }
        pdf.rect(48 + col * (w + 12), y, w, h).lineWidth(0.5).strokeColor('#DDDAF0').stroke();
        col = 1 - col;
        if (col === 0) pdf.y = y + h + 10;
        else pdf.y = y;
      }
      if (col === 1) pdf.y += h + 10;
      pdf.x = 48;
    }

    // Actions correctives
    this.section(pdf, 'Actions correctives');
    if (!actions.length) {
      const suggested: string[] = p?.actions ?? [];
      pdf.fillColor(MUTED).font('Helvetica').fontSize(10).text('Aucune action assignée.', { width: W });
      if (suggested.length) this.bullets(pdf, "Actions proposées par l'IA", suggested, W);
    } else {
      const cols = [W * 0.42, W * 0.22, W * 0.16, W * 0.2];
      this.row(pdf, ['Action', 'Responsable', 'Échéance', 'Statut'], cols, true);
      for (const a of actions) {
        const status = `${ACTION_STATUS[a.status]}${a.overdue ? ' (en retard)' : ''}`;
        this.row(pdf, [latin(a.title), latin(a.assignee?.fullName) || '-', fmtDay(a.dueDate), status], cols, false);
        if (a.completionNote) {
          pdf.fillColor(MUTED).font('Helvetica-Oblique').fontSize(8.5).text(`   Note : ${latin(a.completionNote)}`, 48, pdf.y, { width: W });
          pdf.moveDown(0.2);
        }
      }
    }

    // Historique
    this.section(pdf, 'Historique');
    for (const h of i.history) {
      this.room(pdf, 16);
      pdf.fillColor(INK).font('Helvetica').fontSize(9.5)
        .text(`${fmtDate(h.at)} - ${latin(h.by?.fullName) || '-'} : ${h.from ? STATUS[h.from] + ' -> ' : ''}${STATUS[h.to]}${h.comment ? ` (« ${latin(h.comment)} »)` : ''}`, 48, pdf.y, { width: W });
    }

    // Pied de page
    const range = pdf.bufferedPageRange();
    for (let n = range.start; n < range.start + range.count; n++) {
      pdf.switchToPage(n);
      const bottom = pdf.page.height - 30;
      pdf.page.margins.bottom = 0;
      pdf.fillColor(MUTED).font('Helvetica').fontSize(8)
        .text(`${i.reference} · Document généré par SafeLens · page ${n + 1}/${range.count}`, 48, bottom, { width: W, align: 'center', lineBreak: false });
    }
    pdf.end();
    return { buffer: await done, filename: `${i.reference}.pdf` };
  }

  // ---------- éléments ----------

  private room(pdf: PDFKit.PDFDocument, h: number) {
    if (pdf.y + h > pdf.page.height - 60) pdf.addPage();
  }

  private section(pdf: PDFKit.PDFDocument, title: string) {
    this.room(pdf, 60);
    pdf.moveDown(0.9);
    pdf.x = 48;
    pdf.fillColor(BRAND).font('Helvetica-Bold').fontSize(12).text(title.toUpperCase(), { characterSpacing: 0.5 });
    const y = pdf.y + 2;
    pdf.moveTo(48, y).lineTo(pdf.page.width - 48, y).lineWidth(0.8).strokeColor('#DDDAF0').stroke();
    pdf.y = y + 6;
  }

  private badge(pdf: PDFKit.PDFDocument, text: string, color: string) {
    pdf.font('Helvetica-Bold').fontSize(9.5);
    const w = pdf.widthOfString(text) + 16, y = pdf.y;
    pdf.roundedRect(48, y, w, 18, 9).fill(color);
    pdf.fillColor('#FFFFFF').text(text, 56, y + 4.5, { lineBreak: false });
    pdf.y = y + 18;
    pdf.x = 48;
  }

  private grid(pdf: PDFKit.PDFDocument, facts: [string, string][], W: number) {
    const colW = W / 2;
    for (let k = 0; k < facts.length; k += 2) {
      const y = pdf.y;
      let maxY = y;
      for (let c = 0; c < 2 && k + c < facts.length; c++) {
        const [label, value] = facts[k + c];
        const x = 48 + c * colW;
        pdf.fillColor(MUTED).font('Helvetica').fontSize(8.5).text(label.toUpperCase(), x, y, { width: colW - 10 });
        pdf.fillColor(INK).font('Helvetica-Bold').fontSize(10.5).text(value, x, pdf.y + 1, { width: colW - 10 });
        maxY = Math.max(maxY, pdf.y);
      }
      pdf.y = maxY + 6;
    }
    pdf.x = 48;
  }

  private bullets(pdf: PDFKit.PDFDocument, title: string, items: string[], W: number) {
    pdf.moveDown(0.4);
    pdf.fillColor(INK).font('Helvetica-Bold').fontSize(10).text(title, 48, pdf.y, { width: W });
    pdf.font('Helvetica').fontSize(10);
    for (const it of items) pdf.text(`•  ${latin(it)}`, 56, pdf.y + 1, { width: W - 8 });
    pdf.x = 48;
  }

  private row(pdf: PDFKit.PDFDocument, cells: string[], widths: number[], header: boolean) {
    pdf.font(header ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5);
    const h = Math.max(...cells.map((c, k) => pdf.heightOfString(c, { width: widths[k] - 8 }))) + 8;
    this.room(pdf, h);
    const y = pdf.y;
    if (header) pdf.rect(48, y, widths.reduce((a, b) => a + b, 0), h).fill('#F1EEFD');
    let x = 48;
    cells.forEach((c, k) => {
      pdf.fillColor(INK).text(c, x + 4, y + 4, { width: widths[k] - 8 });
      x += widths[k];
    });
    pdf.moveTo(48, y + h).lineTo(x, y + h).lineWidth(0.4).strokeColor('#E4E1F2').stroke();
    pdf.y = y + h;
    pdf.x = 48;
  }

  /** Matrice 5×5 probabilité (lignes) × conséquence (colonnes), case de l'incident cerclée. */
  private matrix(pdf: PDFKit.PDFDocument, x0: number, y0: number, prob: number, cons: number) {
    const c = 26;
    pdf.font('Helvetica').fontSize(7).fillColor(MUTED);
    pdf.text('P \\ C', x0, y0 + 9, { width: c, align: 'center' });
    for (let k = 1; k <= 5; k++) pdf.text(String(k), x0 + k * c, y0 + 9, { width: c, align: 'center' });
    for (let p = 5; p >= 1; p--) {
      const y = y0 + (6 - p) * c;
      pdf.fillColor(MUTED).text(String(p), x0, y + 9, { width: c, align: 'center' });
      for (let k = 1; k <= 5; k++) {
        const score = p * k;
        const x = x0 + k * c;
        pdf.rect(x, y, c - 2, c - 2).fill(SEV_COLOR[severityFromScore(score)]);
        pdf.fillColor('#FFFFFF').fontSize(8).text(String(score), x, y + 8, { width: c - 2, align: 'center' });
        if (p === prob && k === cons) pdf.circle(x + (c - 2) / 2, y + (c - 2) / 2, c / 2 - 1).lineWidth(2.2).strokeColor(INK).stroke();
      }
    }
  }
}
