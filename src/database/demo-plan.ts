import { readFileSync } from 'fs';
import { join } from 'path';
import { AuthUser } from '../common/decorators';
import { SiteBoardService } from '../site-board/site-board.service';
import { MarkerKind, SiteKind } from '../sites/site.schema';
import { SitesService } from '../sites/sites.service';
import { userSiteIds } from '../users/user.schema';
import { UsersService } from '../users/users.service';

export const TEST_SITE = { name: 'TEST · plan d’évacuation', code: 'TEST' };

/** Image de 2600 × 1574 ; repères relevés sur une vue de 2464 × 1491, posés sur ceux du plan affiché au mur. */
const at = (x: number, y: number) => ({ x: +(x / 2464).toFixed(4), y: +(y / 1491).toFixed(4) });
const SIGNS: [MarkerKind, string, number, number][] = [
  [MarkerKind.Exit, 'Escalier 1', 680, 1195], [MarkerKind.Exit, 'Escalier 2', 1690, 976], [MarkerKind.Exit, 'Escalier 3', 721, 388],
  [MarkerKind.Extinguisher, 'Salle 207', 1463, 183], [MarkerKind.Extinguisher, 'Salle 214', 500, 426], [MarkerKind.Extinguisher, 'Hall', 690, 949],
  [MarkerKind.Extinguisher, 'Couloir 200', 553, 1153], [MarkerKind.Extinguisher, 'Salle 201', 1432, 967],
  [MarkerKind.FirstAid, 'Salle 215b', 500, 673], [MarkerKind.FirstAid, 'Salle 216b', 1085, 1033], [MarkerKind.FirstAid, 'Salle 251e', 2019, 1321],
  [MarkerKind.Assembly, 'Rassemblement est', 2305, 172], [MarkerKind.Assembly, 'Rassemblement ouest', 2002, 258],
];

/** Site de test avec un vrai plan d'évacuation public, affecté aux comptes de démo. Peut être relancé. */
export async function seedDemoPlan(users: UsersService, sites: SitesService, board: SiteBoardService): Promise<{ created: boolean; signs: number; staff: string[] }> {
  const hse = await users.findByEmail('hse@safelens.tn');
  if (!hse) throw new Error('hse@safelens.tn manque : lancez d’abord npm run seed');
  const lead: AuthUser = { id: String(hse._id), role: hse.role, siteIds: userSiteIds(hse) };

  const known = (await sites.list()).find((s) => s.code === TEST_SITE.code);
  const site = known ?? (await sites.create({ ...TEST_SITE, kind: SiteKind.Office, location: 'Site fictif pour les essais', lat: 36.899, lng: 10.189, approximate: true }));
  await board.setPlan(lead, site.id, { buffer: readFileSync(join(__dirname, '..', '..', 'demo', 'plan-test.jpg')) });
  await board.setLayout(lead, site.id, { zones: [], markers: SIGNS.map(([kind, label, x, y]) => ({ kind, label, ...at(x, y) })) });

  const staff: string[] = [];
  for (const email of ['inspecteur@safelens.tn', 'superviseur@safelens.tn']) {
    const u = await users.findByEmail(email);
    if (!u) continue;
    const own = userSiteIds(u);
    if (!own.includes(site.id)) await users.update(String(u._id), { siteIds: [...own, site.id] });
    staff.push(email);
  }
  return { created: !known, signs: SIGNS.length, staff };
}
