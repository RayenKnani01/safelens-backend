import { Role } from '../common/role.enum';
import { CreateIncidentDto } from '../incidents/dto/incident.dto';
import { IncidentStatus, IncidentType, Severity } from '../incidents/incident.enums';
import { IncidentsService } from '../incidents/incidents.service';
import { UsersService } from '../users/users.service';

export const DEMO_PASSWORD = 'Demo@2026';

export const DEMO_USERS: [string, string, Role][] = [
  ['Inspecteur Démo', 'inspecteur@safelens.tn', Role.Inspector],
  ['Superviseur Démo', 'superviseur@safelens.tn', Role.Supervisor],
  ['Responsable HSE Démo', 'hse@safelens.tn', Role.HseManager],
  ['Direction Démo', 'direction@safelens.tn', Role.Viewer],
];

const daysAgo = (d: number, h = 9) => {
  const t = new Date();
  t.setDate(t.getDate() - d);
  t.setHours(h, 15, 0, 0);
  return t.toISOString();
};

type Demo = CreateIncidentDto & { path: [IncidentStatus, Role, string?][] };

const S = IncidentStatus;
const R = Role;

/** Incidents fictifs, passés par le vrai workflow. Coordonnées approximatives de régions pétrolières tunisiennes. */
const DEMO_INCIDENTS: Demo[] = [
  { title: 'Ouvrier sans casque sur la plateforme de forage', type: IncidentType.Ppe, severity: Severity.High,
    description: 'Un sous-traitant travaillait sans casque près du derrick pendant une manœuvre de levage.',
    place: 'Plateforme de forage, zone A', location: { lat: 31.51, lng: 9.21 }, occurredAt: daysAgo(1), path: [] },
  { title: 'Fuite d’huile sur la pompe P-102', type: IncidentType.Leak, severity: Severity.Medium,
    description: 'Goutte-à-goutte continu au niveau de la garniture mécanique, flaque d’environ 1 m².',
    place: 'Station de pompage, pompe P-102', location: { lat: 34.74, lng: 10.76 }, occurredAt: daysAgo(2, 14), path: [] },
  { title: 'Fumée près du séparateur', type: IncidentType.Smoke, severity: Severity.Critical,
    description: 'Fumée grise observée au-dessus du séparateur, alarme gaz non déclenchée.',
    place: 'Unité de séparation', location: { lat: 33.88, lng: 10.1 }, occurredAt: daysAgo(3, 11),
    path: [[S.Approved, R.Supervisor], [S.ActionsInProgress, R.HseManager]] },
  { title: 'Déversement de produit chimique au magasin', type: IncidentType.Spill, severity: Severity.High,
    description: 'Fût de 200 L renversé lors du déchargement, produit contenu par le bac de rétention.',
    place: 'Magasin produits chimiques', location: { lat: 34.73, lng: 10.75 }, occurredAt: daysAgo(5, 10),
    path: [[S.Approved, R.Supervisor], [S.ActionsInProgress, R.Supervisor], [S.Verification, R.Supervisor]] },
  { title: 'Gilet haute visibilité manquant', type: IncidentType.Ppe, severity: Severity.Low,
    description: 'Chauffeur de camion-citerne sans gilet dans la zone de chargement.',
    place: 'Zone de chargement', location: { lat: 31.52, lng: 9.22 }, occurredAt: daysAgo(6, 8),
    path: [[S.Returned, R.Supervisor, 'Préciser l’heure et le nom de l’entreprise sous-traitante.']] },
  { title: 'Câble électrique dénudé', type: IncidentType.Electrical, severity: Severity.High,
    description: 'Câble d’alimentation de l’éclairage endommagé, isolant arraché sur 20 cm.',
    place: 'Atelier maintenance', location: { lat: 33.89, lng: 10.11 }, occurredAt: daysAgo(9, 15),
    path: [[S.Approved, R.Supervisor], [S.ActionsInProgress, R.Supervisor], [S.Verification, R.Supervisor], [S.Closed, R.HseManager]] },
  { title: 'Presque-accident : chute d’outil depuis l’échafaudage', type: IncidentType.NearMiss, severity: Severity.Medium,
    description: 'Une clé est tombée de 6 m, personne en dessous. Outils non attachés.',
    place: 'Échafaudage colonne C-3', location: { lat: 34.75, lng: 10.77 }, occurredAt: daysAgo(12, 9),
    path: [[S.Approved, R.HseManager], [S.ActionsInProgress, R.HseManager], [S.Verification, R.HseManager], [S.Closed, R.HseManager]] },
  { title: 'Départ de feu sur un chiffon imbibé', type: IncidentType.Fire, severity: Severity.Critical,
    description: 'Petit feu éteint à l’extincteur en moins d’une minute. Chiffons stockés près d’une source chaude.',
    place: 'Atelier soudure', location: { lat: 31.5, lng: 9.2 }, occurredAt: daysAgo(15, 16),
    path: [[S.Approved, R.Supervisor], [S.ActionsInProgress, R.Supervisor]] },
];

/** Crée les incidents de démo s'il n'y en a aucun. Retourne le nombre créé. */
export async function seedDemoIncidents(users: UsersService, incidents: IncidentsService): Promise<number> {
  const byRole = new Map<Role, { id: string; role: Role }>();
  for (const [, email, role] of DEMO_USERS) {
    const u = await users.findByEmail(email);
    if (u) byRole.set(role, { id: String(u._id), role });
  }
  const reporter = byRole.get(Role.Inspector);
  if (!reporter || byRole.size < DEMO_USERS.length) return 0;

  const existing = await incidents.list(reporter, { page: 1, limit: 1 });
  if (existing.total > 0) return 0;

  for (const { path, ...dto } of DEMO_INCIDENTS) {
    const { incident } = await incidents.create(reporter, { ...dto, submit: true });
    for (const [to, role, comment] of path) {
      await incidents.transition(byRole.get(role)!, incident.id, { to, comment });
    }
  }
  return DEMO_INCIDENTS.length;
}
