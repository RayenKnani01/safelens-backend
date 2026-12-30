import { Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { AuthUser } from '../common/decorators';
import { ppeOf } from './ppe.catalog';
import { PpeService } from './ppe.service';

/** Liste de commande : ce qui manque ou manquera dans le mois. */
@Injectable()
export class PpeExportService {
  constructor(private readonly ppe: PpeService) {}

  async xlsx(user: AuthUser, siteId?: string) {
    const lines = await this.ppe.toOrder(user, siteId);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'DerrickSafe - ETAP';
    const ws = wb.addWorksheet('EPI à commander', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: 'EPI', key: 'item', width: 30 }, { header: 'Taille', key: 'size', width: 9 }, { header: 'Site', key: 'site', width: 32 },
      { header: 'En stock', key: 'quantity', width: 11 }, { header: 'Seuil', key: 'min', width: 9 }, { header: 'Remis par mois', key: 'perMonth', width: 16 },
      { header: 'Jours restants', key: 'daysLeft', width: 15 }, { header: 'À commander', key: 'toOrder', width: 14 },
    ];
    for (const l of lines) ws.addRow({ ...l, item: ppeOf(l.item).label, size: l.size || '—', site: l.siteName ?? '' });
    const head = ws.getRow(1);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B3C49' } };
    ws.getColumn('toOrder').font = { bold: true };
    head.getCell('toOrder').font = { bold: true, color: { argb: 'FFFFFFFF' } };
    return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `epi-a-commander-${new Date().toISOString().slice(0, 10)}.xlsx` };
  }
}
