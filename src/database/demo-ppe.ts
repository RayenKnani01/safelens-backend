import { AuthUser } from '../common/decorators';
import { PpeKey } from '../ppe/ppe.catalog';
import { PpeService } from '../ppe/ppe.service';
import { userSiteIds } from '../users/user.schema';
import { UsersService } from '../users/users.service';

/** Stock d'EPI de démonstration sur un site commun à l'inspecteur et au superviseur. Quantités et noms inventés. */
export async function seedDemoPpe(users: UsersService, ppe: PpeService): Promise<number> {
  const who = async (email: string): Promise<AuthUser> => {
    const u = await users.findByEmail(email);
    if (!u) throw new Error(`${email} manque : lancez d'abord npm run seed`);
    return { id: String(u._id), role: u.role, siteIds: userSiteIds(u) };
  };
  const insp = await who('inspecteur@safelens.tn'), sup = await who('superviseur@safelens.tn');
  const siteId = insp.siteIds?.find((s) => sup.siteIds?.includes(s)) ?? sup.siteIds?.[0];
  if (!siteId) throw new Error('Affectez un site au superviseur de démo');
  if ((await ppe.overview(sup, siteId)).stock.length) throw new Error('Ce site a déjà un stock d’EPI : rien n’a été ajouté');

  const lots: [PpeKey, string, number, number][] = [
    ['helmet', '', 24, 10], ['glasses', '', 40, 15], ['ear', '', 200, 50], ['gloves', '8', 30, 12], ['gloves', '9', 14, 12], ['gloves', '10', 45, 12],
    ['boots', '41', 6, 4], ['boots', '42', 8, 4], ['boots', '43', 5, 4], ['vest', 'L', 18, 8], ['vest', 'XL', 9, 8], ['coverall', 'L', 12, 6], ['respirator', 'M', 10, 5],
  ];
  const line = new Map<string, string>();
  for (const [item, size, quantity, min] of lots) {
    const s = await ppe.receive(sup, { siteId, item, size, quantity, comment: 'Stock de départ (démo)' });
    await ppe.setMin(sup, s.id, min);
    line.set(`${item}${size}`, s.id);
  }
  const day = 86_400_000;
  const unit = (item: PpeKey, serial: string, days: number) => ppe.createUnit(sup, { siteId, item, serial, lastCheckAt: new Date(Date.now() - days * day).toISOString() });
  const harness = await unit('harness', 'HN-0141', 40);
  await unit('harness', 'HN-0142', 175); // contrôle bientôt
  await unit('harness', 'HN-0098', 230); // contrôle dépassé
  await unit('gas_detector', 'GD-2207', 20);
  await unit('scba', 'ARI-011', 12);

  for (const [item, size, quantity, holderName] of [
    ['gloves', '9', 2, 'Ali Trabelsi'], ['gloves', '9', 2, 'Karim Ayari'], ['vest', 'XL', 1, 'Karim Ayari'], ['boots', '42', 1, 'Ali Trabelsi'], ['glasses', '', 1, 'Ali Trabelsi'],
  ] as [PpeKey, string, number, string][]) await ppe.give(sup, { siteId, item, size, quantity, holderName });
  const helmet = await ppe.give(sup, { siteId, item: 'helmet', holderId: insp.id });
  await ppe.confirm(insp, helmet.id);
  await ppe.give(sup, { siteId, item: 'harness', unitId: harness.id, holderId: insp.id });
  await ppe.request(insp, { siteId, item: 'gloves', size: '9', quantity: 1, reason: 'worn', note: 'Paume déchirée' });
  return lots.length;
}
