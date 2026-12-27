import { AuthUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { PermitType } from '../permits/permit.catalog';
import { PermitDetail, PermitsService } from '../permits/permits.service';
import { UsersService } from '../users/users.service';
import { userSiteIds } from '../users/user.schema';

const H = 3_600_000;

/** Quatre permis du jour, passés par le vrai parcours : à signer, accordé, en cours, rendu. Les noms sont inventés. */
export async function seedDemoPermits(users: UsersService, permits: PermitsService): Promise<number> {
  const who = async (email: string): Promise<AuthUser> => {
    const u = await users.findByEmail(email);
    if (!u) throw new Error(`${email} manque : lancez d'abord npm run seed`);
    return { id: String(u._id), role: u.role, siteIds: userSiteIds(u) };
  };
  const insp = await who('inspecteur@safelens.tn'), sup = await who('superviseur@safelens.tn'), hse = await who('hse@safelens.tn');
  // Un site commun à l'inspecteur et au superviseur, pour que les deux puissent agir.
  const siteId = insp.siteIds?.find((s) => sup.siteIds?.includes(s)) ?? insp.siteIds?.[0];
  if (!siteId || hse.role !== Role.HseManager) throw new Error('Affectez un même site à l’inspecteur et au superviseur de démo');
  const at = (h: number) => new Date(Date.now() + h * H).toISOString();
  const ask = (type: PermitType, title: string, place: string, over: object = {}) =>
    permits.create(insp, { type, title, place, siteId, startAt: at(-0.1), endAt: at(7.9), workers: ['Ali Trabelsi', 'Karim Ayari'], ...over });
  const all = (l: PermitDetail['checks']) => ({ checks: l.map((c) => ({ key: c.key, value: 'ok' as const })) });
  const gas = { o2: 20.9, lel: 0, h2s: 0, co: 1 };

  await ask(PermitType.HotWork, 'Soudure du support de la ligne 6 pouces', 'Rack R-4, près du séparateur S-201', {
    description: 'Remplacement d’un support corrodé. Soudure à l’arc, environ 3 heures.', company: 'Entreprise extérieure (démo)', extraChecks: ['Bâche anti-étincelles posée au-dessus du caniveau'],
  });
  const paint = await ask(PermitType.Height, 'Peinture du garde-corps du bac T-101', 'Bac T-101, passerelle haute');
  await permits.approve(sup, paint.id, 'Vu sur place, vent faible');
  const tank = await ask(PermitType.ConfinedSpace, 'Nettoyage du ballon V-3', 'Ballon V-3', { isolations: 'Vannes V-31 et V-32 fermées et cadenassées (cadenas 14 et 15)' });
  await permits.approve(sup, tank.id, 'Le soudage du rack R-4 attend la sortie de l’équipe');
  await permits.approve(hse, tank.id, 'Secours prévenus');
  await permits.addGasTest(insp, tank.id, gas);
  await permits.start(insp, tank.id, all(tank.checks));
  const pump = await ask(PermitType.ColdWork, 'Changement de la garniture de la pompe P-102', 'Pompe P-102');
  await permits.approve(sup, pump.id, 'Pompe à 80 m du rack R-4, soudage après la restitution');
  await permits.start(insp, pump.id, all(pump.checks));
  await permits.handBack(insp, pump.id, all(pump.closing));
  return 4;
}
