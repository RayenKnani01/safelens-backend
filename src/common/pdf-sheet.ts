export const BRAND = '#5B3FD9';
export const INK = '#1C1B29';
export const MUTED = '#6B6A80';

/** Helvetica (polices PDF standard) : caractères latins seulement. */
export const latin = (s: string | null | undefined) =>
  (s ?? '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/œ/g, 'oe').replace(/Œ/g, 'OE')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\u00FF€]/g, '');
export const fmtDate = (d?: Date | string | null) =>
  d ? new Date(d).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Tunis' }) : '-';
export const fmtDay = (d?: Date | string | null) => (d ? new Date(d).toLocaleDateString('fr-FR', { timeZone: 'Africa/Tunis' }) : '-');

/** Éléments communs aux fiches PDF (incident, permis de travail). */
export abstract class PdfSheet {
  protected room(pdf: PDFKit.PDFDocument, h: number) {
    if (pdf.y + h > pdf.page.height - 60) pdf.addPage();
  }

  protected section(pdf: PDFKit.PDFDocument, title: string) {
    this.room(pdf, 60);
    pdf.moveDown(0.9);
    pdf.x = 48;
    pdf.fillColor(BRAND).font('Helvetica-Bold').fontSize(12).text(title.toUpperCase(), { characterSpacing: 0.5 });
    const y = pdf.y + 2;
    pdf.moveTo(48, y).lineTo(pdf.page.width - 48, y).lineWidth(0.8).strokeColor('#DDDAF0').stroke();
    pdf.y = y + 6;
  }

  protected badge(pdf: PDFKit.PDFDocument, text: string, color: string) {
    pdf.font('Helvetica-Bold').fontSize(9.5);
    const w = pdf.widthOfString(text) + 16, y = pdf.y;
    pdf.roundedRect(48, y, w, 18, 9).fill(color);
    pdf.fillColor('#FFFFFF').text(text, 56, y + 4.5, { lineBreak: false });
    pdf.y = y + 18;
    pdf.x = 48;
  }

  protected grid(pdf: PDFKit.PDFDocument, facts: [string, string][], W: number) {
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

  protected bullets(pdf: PDFKit.PDFDocument, title: string, items: string[], W: number) {
    pdf.moveDown(0.4);
    pdf.fillColor(INK).font('Helvetica-Bold').fontSize(10).text(title, 48, pdf.y, { width: W });
    pdf.font('Helvetica').fontSize(10);
    for (const it of items) pdf.text(`•  ${latin(it)}`, 56, pdf.y + 1, { width: W - 8 });
    pdf.x = 48;
  }

  protected row(pdf: PDFKit.PDFDocument, cells: string[], widths: number[], header: boolean) {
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

  /** Référence et numéro de page en bas de chaque page. */
  protected footer(pdf: PDFKit.PDFDocument, reference: string, W: number) {
    const range = pdf.bufferedPageRange();
    for (let n = range.start; n < range.start + range.count; n++) {
      pdf.switchToPage(n);
      const bottom = pdf.page.height - 30;
      pdf.page.margins.bottom = 0;
      pdf.fillColor(MUTED).font('Helvetica').fontSize(8)
        .text(`${reference} · Document généré par SafeLens · page ${n + 1}/${range.count}`, 48, bottom, { width: W, align: 'center', lineBreak: false });
    }
  }
}
