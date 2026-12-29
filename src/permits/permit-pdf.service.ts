import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import PDFDocument from 'pdfkit';
import * as QRCode from 'qrcode';
import { AuthUser } from '../common/decorators';
import { BRAND, fmtDate, INK, latin, MUTED, PdfSheet } from '../common/pdf-sheet';
import { ruleOf } from './permit.catalog';
import { PermitStatus as S } from './permit.schema';
import { PermitsService } from './permits.service';

export const PERMIT_STATUS_LABELS: Record<S, string> = {
  requested: 'Attend le superviseur', hse_review: 'Attend le responsable HSE', approved: 'Accordé', active: 'Travail en cours', suspended: 'Suspendu',
  expired: 'Expiré', handed_back: 'Rendu, à vérifier', closed: 'Clos', rejected: 'Refusé', cancelled: 'Annulé',
};
const COLOR: Record<S, string> = {
  requested: '#B27700', hse_review: '#B27700', approved: '#2563C9', active: '#1F8A5B', suspended: '#C2261A', expired: '#C2261A',
  handed_back: '#6B46C1', closed: '#4A5568', rejected: '#C2261A', cancelled: '#4A5568',
};
const EVENTS: Record<string, string> = {
  requested: 'Demandé', supervisor_signed: 'Signé par le superviseur', hse_signed: 'Signé par le responsable HSE', rejected: 'Refusé', cancelled: 'Annulé', rescheduled: 'Déplacé',
  gas_ok: 'Mesure de gaz conforme', gas_bad: 'Mesure de gaz hors limites', started: 'Travail commencé', suspended: 'Travail arrêté', resumed: 'Reprise autorisée',
  expired: 'Heure de fin dépassée', lapsed: 'Expiré sans être utilisé', handed_back: 'Zone rendue', hand_back_refused: 'Zone refusée, à remettre en état', closed: 'Clos',
};

/** Permis à afficher sur le chantier. Le QR code ouvre son état réel : le papier peut être dépassé. */
@Injectable()
export class PermitPdfService extends PdfSheet {
  private readonly log = new Logger(PermitPdfService.name);

  constructor(private readonly permits: PermitsService, private readonly config: ConfigService) {
    super();
  }

  async render(user: AuthUser, id: string): Promise<{ buffer: Buffer; filename: string }> {
    const p = await this.permits.get(user, id);
    const rule = ruleOf(p.type);
    const pdf = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: `${p.reference} - ${latin(p.title)}`, Author: 'SafeLens - ETAP' } });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => pdf.on('end', () => resolve(Buffer.concat(chunks))));
    const W = pdf.page.width - 96;

    pdf.rect(0, 0, pdf.page.width, 92).fill(BRAND);
    pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(20).text(`Permis de travail : ${latin(rule.label.toLowerCase())}`, 48, 26, { width: W });
    pdf.font('Helvetica').fontSize(10).text(`SafeLens · ETAP · ${p.reference}`, 48, 56);
    pdf.text(`Édité le ${fmtDate(new Date())}`, 48, 56, { width: W, align: 'right' });

    // QR code en haut à droite
    const qr = 92, qx = pdf.page.width - 48 - qr;
    try {
      const png = await QRCode.toBuffer(`${this.config.get<string>('webUrl')}/permits/${p.id}`, { margin: 0, width: 300 });
      pdf.image(png, qx, 110, { width: qr });
      pdf.fillColor(MUTED).font('Helvetica').fontSize(7.5).text('État en direct', qx, 110 + qr + 4, { width: qr, align: 'center' });
    } catch (e) {
      this.log.warn(`QR code : ${(e as Error).message}`);
    }
    const L = W - qr - 20;
    pdf.y = 112;
    pdf.fillColor(INK).font('Helvetica-Bold').fontSize(16).text(latin(p.title), 48, pdf.y, { width: L });
    pdf.moveDown(0.4);
    this.badge(pdf, latin(PERMIT_STATUS_LABELS[p.status]), COLOR[p.status]);
    pdf.moveDown(0.8);
    this.grid(pdf, [['Site', latin(p.siteName) || '-'], ['Lieu exact', latin(p.place)], ['Début', fmtDate(p.startAt)], ['Fin de validité', fmtDate(p.endAt)]], L);
    pdf.y = Math.max(pdf.y, 110 + qr + 22);
    this.grid(pdf, [
      ['Responsable des travaux', latin(p.holder?.fullName) || '-'], ['Demandeur', latin(p.requester?.fullName) || '-'],
      ['Entreprise', latin(p.company) || 'ETAP'], ['Intervenants', latin(p.workers.join(', '))],
    ], W);
    if (p.description) {
      this.section(pdf, 'Travail à faire');
      pdf.fillColor(INK).font('Helvetica').fontSize(10.5).text(latin(p.description), 48, pdf.y, { width: W, lineGap: 2 });
    }
    if (p.isolations) {
      this.section(pdf, 'Consignations');
      pdf.fillColor(INK).font('Helvetica').fontSize(10.5).text(latin(p.isolations), 48, pdf.y, { width: W, lineGap: 2 });
    }

    const mark = (v: string) => (v === 'ok' ? 'Fait' : v === 'na' ? 'Sans objet' : 'À confirmer');
    this.section(pdf, 'Précautions avant de commencer');
    for (const c of p.checks) this.row(pdf, [latin(c.text) + (c.comment ? ` (${latin(c.comment)})` : ''), mark(c.value)], [W * 0.8, W * 0.2], false);

    if (p.gasRequired || p.gasTests.length) {
      this.section(pdf, 'Mesures de gaz');
      const l = p.gasLimits;
      pdf.fillColor(MUTED).font('Helvetica').fontSize(9)
        .text(`Limites : O2 ${l.o2Min} à ${l.o2Max} %, gaz inflammable < ${l.lelMax} % LIE, H2S < ${l.h2sMax} ppm, CO < ${l.coMax} ppm`.replace(/(\d)\.(\d)/g, '$1,$2'), 48, pdf.y, { width: W });
      pdf.moveDown(0.4);
      const cols = [W * 0.24, W * 0.12, W * 0.12, W * 0.12, W * 0.12, W * 0.28];
      this.row(pdf, ['Date', 'O2 %', 'LIE %', 'H2S ppm', 'CO ppm', 'Résultat'], cols, true);
      for (const g of p.gasTests.slice(-8)) {
        this.row(pdf, [fmtDate(g.at), ...[g.o2, g.lel, g.h2s, g.co].map((v) => String(v).replace('.', ',')), `${g.ok ? 'Conforme' : 'HORS LIMITES'} - ${latin(g.by?.fullName)}`], cols, false);
      }
      if (!p.gasTests.length) pdf.fillColor(MUTED).font('Helvetica').fontSize(10).text('Aucune mesure enregistrée.', 48, pdf.y + 4, { width: W });
    }

    this.section(pdf, 'Signatures et suivi');
    for (const e of p.events) {
      this.room(pdf, 16);
      pdf.fillColor(INK).font('Helvetica').fontSize(9.5)
        .text(`${fmtDate(e.at)} - ${latin(EVENTS[e.event] ?? e.event)} - ${latin(e.by?.fullName) || 'SafeLens'}${e.comment ? ` : ${latin(e.comment)}` : ''}`, 48, pdf.y, { width: W });
    }
    if (p.status === S.HandedBack || p.status === S.Closed) {
      this.section(pdf, 'Remise en état');
      for (const c of p.closing) this.row(pdf, [latin(c.text) + (c.comment ? ` (${latin(c.comment)})` : ''), mark(c.value)], [W * 0.8, W * 0.2], false);
    }
    this.room(pdf, 40);
    pdf.moveDown(0.8);
    pdf.fillColor(MUTED).font('Helvetica-Oblique').fontSize(8.5)
      .text('En cas de danger, arrêtez le travail et prévenez le superviseur. Ce papier ne vaut que si le QR code indique « Travail en cours ».', 48, pdf.y, { width: W });

    this.footer(pdf, p.reference, W);
    pdf.end();
    return { buffer: await done, filename: `${p.reference}.pdf` };
  }
}
