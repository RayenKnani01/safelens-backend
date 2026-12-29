export const BRAND = '#0B3C49';
export const ORANGE = '#FF6B1A';
export const INK = '#10262D';
export const MUTED = '#556A70';

/** Symbole du logo, version blanche : mêmes tracés que le fichier d'origine (grille de 512). */
const SYMBOL: { color: string; width: number; d: string }[] = [
  { color: ORANGE, width: 26, d: 'M92 338H208L232 290L268 392L294 338H420' },
  { color: '#FFFFFF', width: 32, d: 'M256 40L436 98V256C436 366 364 438 256 478C148 438 76 366 76 256V98Z' },
  ...['M222 126H290', 'M238 126L176 296', 'M274 126L336 296', 'M219 178H293', 'M200 236H312'].map((d) => ({ color: '#FFFFFF', width: 26, d })),
];

/** Helvetica (polices PDF standard) : caractères latins seulement. */
export const latin = (s: string | null | undefined) =>
  (s ?? '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/œ/g, 'oe').replace(/Œ/g, 'OE')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\u00FF€]/g, '');
export const fmtDate = (d?: Date | string | null) =>
  d ? new Date(d).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Tunis' }) : '-';
export const fmtDay = (d?: Date | string | null) => (d ? new Date(d).toLocaleDateString('fr-FR', { timeZone: 'Africa/Tunis' }) : '-');

/** Éléments communs aux fiches PDF (incident, permis de travail). */
export abstract class PdfSheet {
  /** Bandeau du haut : symbole, titre, référence et date. */
  protected banner(pdf: PDFKit.PDFDocument, title: string, reference: string, edited: string) {
    pdf.rect(0, 0, pdf.page.width, 92).fill(BRAND);
    pdf.save().translate(40, 14).scale(64 / 512).lineCap('round').lineJoin('round');
    for (const s of SYMBOL) pdf.path(s.d).lineWidth(s.width).strokeColor(s.color).stroke();
    pdf.restore();
    const x = 112, w = pdf.page.width - 48 - x;
    pdf.fillColor('#FFFFFF').font('Helvetica-Bold');
    for (let size = 20; size >= 12 && pdf.fontSize(size).widthOfString(title) > w; size--); // un titre long rapetisse au lieu de passer à la ligne
    pdf.text(title, x, 26, { lineBreak: false });
    pdf.font('Helvetica').fontSize(10).text(`DerrickSafe · ETAP · ${reference}`, x, 55, { lineBreak: false });
    pdf.text(edited, x, 55, { width: w, align: 'right' });
  }

  protected room(pdf: PDFKit.PDFDocument, h: number) {
    if (pdf.y + h > pdf.page.height - 60) pdf.addPage();
  }

  protected section(pdf: PDFKit.PDFDocument, title: string) {
    this.room(pdf, 60);
    pdf.moveDown(0.9);
    pdf.x = 48;
    pdf.fillColor(BRAND).font('Helvetica-Bold').fontSize(12).text(title.toUpperCase(), { characterSpacing: 0.5 });
    const y = pdf.y + 2;
    pdf.moveTo(48, y).lineTo(pdf.page.width - 48, y).lineWidth(0.8).strokeColor('#D3E1E4').stroke();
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
    if (header) pdf.rect(48, y, widths.reduce((a, b) => a + b, 0), h).fill('#E8F1F3');
    let x = 48;
    cells.forEach((c, k) => {
      pdf.fillColor(INK).text(c, x + 4, y + 4, { width: widths[k] - 8 });
      x += widths[k];
    });
    pdf.moveTo(48, y + h).lineTo(x, y + h).lineWidth(0.4).strokeColor('#DEE8EA').stroke();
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
        .text(`${reference} · Document généré par DerrickSafe · page ${n + 1}/${range.count}`, 48, bottom, { width: W, align: 'center', lineBreak: false });
    }
  }
}
