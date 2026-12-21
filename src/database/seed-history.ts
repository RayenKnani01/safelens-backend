/**
 * Historique de démonstration : ~80 incidents sur les 6 derniers mois, sur les 13 sites ETAP, avec leurs actions
 * correctives (réalisées, vérifiées, en retard), pour que les tendances du tableau de bord aient du sens.
 * Données fictives, marquées clientUuid « hist-… ». Idempotent ; `--remove` les supprime.
 *   npm run seed:history            npm run seed:history -- --remove
 */
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AppModule } from '../app.module';
import { ActionStatus, CorrectiveAction } from '../incidents/actions/action.schema';
import { IncidentStatus as S, IncidentType as T, Severity as V } from '../incidents/incident.enums';
import { Incident } from '../incidents/incident.schema';
import { IncidentsService } from '../incidents/incidents.service';
import { Site } from '../sites/site.schema';
import { UsersService } from '../users/users.service';

/** Générateur pseudo-aléatoire déterministe : même historique à chaque exécution. */
let seed = 20261221;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <X>(xs: X[]) => xs[Math.floor(rnd() * xs.length)];
const DAY = 86_400_000;
const H = 3_600_000;

const SCENARIOS: { type: T; sev: V[]; titles: string[]; places: string[]; actions: string[] }[] = [
  { type: T.Ppe, sev: [V.Medium, V.High, V.Medium, V.Low], titles: ['Agent sans casque sur la plateforme', 'Gilet haute visibilité non porté', 'Gants absents lors de la manutention', 'Lunettes de protection non portées'],
    places: ['Plancher de forage', 'Zone de chargement', 'Atelier maintenance', 'Parc à tubes'], actions: ['Sensibiliser l’équipe au port des EPI', 'Réapprovisionner le stock d’EPI', 'Afficher la signalétique EPI obligatoire'] },
  { type: T.Leak, sev: [V.High, V.Medium, V.Critical, V.High], titles: ['Fuite d’huile sur la pompe P-102', 'Fuite de gaz au niveau d’une bride', 'Suintement sur une vanne de manifold', 'Fuite sur la ligne d’export'],
    places: ['Station de pompage', 'Manifold', 'Séparateur', 'Ligne d’export'], actions: ['Remplacer le joint de la bride', 'Contrôler l’étanchéité au détecteur', 'Isoler et purger la ligne'] },
  { type: T.Spill, sev: [V.Medium, V.High, V.Medium], titles: ['Déversement de brut au bac 3', 'Fût d’huile renversé', 'Débordement de la fosse de rétention'],
    places: ['Parc de stockage', 'Magasin produits chimiques', 'Aire de lavage'], actions: ['Récupérer avec absorbants et évacuer les déchets', 'Poser un bac de rétention', 'Vérifier les alarmes de niveau'] },
  { type: T.Fire, sev: [V.Critical, V.High], titles: ['Départ de feu sur un moteur', 'Feu de câbles dans le local électrique'],
    places: ['Groupe électrogène', 'Local électrique'], actions: ['Vérifier les extincteurs de la zone', 'Inspecter le câblage', 'Organiser un exercice incendie'] },
  { type: T.Smoke, sev: [V.Medium, V.High], titles: ['Fumée noire à la torche', 'Dégagement de fumée au compresseur'],
    places: ['Torche', 'Compresseur K-201'], actions: ['Régler la combustion de la torche', 'Contrôler le compresseur'] },
  { type: T.Fall, sev: [V.High, V.Medium], titles: ['Travail en hauteur sans harnais', 'Garde-corps d’échafaudage manquant'],
    places: ['Échafaudage colonne C-3', 'Mât de forage'], actions: ['Fournir des harnais et former l’équipe', 'Réparer le garde-corps avant reprise'] },
  { type: T.Electrical, sev: [V.High, V.Medium], titles: ['Armoire électrique ouverte sans consignation', 'Câble dénudé au sol'],
    places: ['Sous-station', 'Atelier'], actions: ['Rappeler la procédure de consignation', 'Remplacer le câble endommagé'] },
  { type: T.NearMiss, sev: [V.Low, V.Medium], titles: ['Chute d’outil évitée de justesse', 'Véhicule en marche arrière sans guide'],
    places: ['Plancher de forage', 'Parking engins'], actions: ['Attacher les outils en hauteur', 'Désigner un guide pour les manœuvres'] },
];
const SITE_WEIGHT: Record<string, number> = { EBM: 5, ASH: 4, MSK: 3, GTP: 3, SKH: 3, NWR: 2, EZZ: 2, STIR: 2, SBR: 2, SEI: 1, HSD: 1, CES: 1, HQ: 0 };

async function run() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const incidents = app.get<Model<Incident>>(getModelToken(Incident.name));
  const actions = app.get<Model<CorrectiveAction>>(getModelToken(CorrectiveAction.name));
  const sitesModel = app.get<Model<Site>>(getModelToken(Site.name));
  const service = app.get(IncidentsService) as any;
  const users = app.get(UsersService);

  if (process.argv.includes('--remove')) {
    const old = await incidents.find({ clientUuid: /^hist-/ }, { _id: 1 }).exec();
    await actions.deleteMany({ incidentId: { $in: old.map((d) => d._id) } }).exec();
    const r = await incidents.deleteMany({ clientUuid: /^hist-/ }).exec();
    console.log(`- ${r.deletedCount} incidents d'historique supprimés`);
    return app.close();
  }
  if (await incidents.exists({ clientUuid: /^hist-/ })) {
    console.log('Historique déjà présent (npm run seed:history -- --remove pour le recréer).');
    return app.close();
  }

  const who = async (email: string) => (await users.findByEmail(email))!._id as Types.ObjectId;
  const inspector = await who('inspecteur@safelens.tn');
  const supervisor = await who('superviseur@safelens.tn');
  const hse = await who('hse@safelens.tn');
  const sites = (await sitesModel.find({ active: true }).exec()) as any[];
  const weighted = sites.flatMap((s) => Array(SITE_WEIGHT[s.code] ?? 1).fill(s));

  const now = Date.now();
  let made = 0;
  let madeActions = 0;
  // 6 mois pleins avant le mois en cours, avec une tendance à la baisse (effet de la démarche).
  for (let m = 6; m >= 1; m--) {
    const count = 9 + Math.round((m - 1) * 1.6) + Math.floor(rnd() * 4);
    for (let k = 0; k < count; k++) {
      const sc = pick(SCENARIOS);
      const site = pick(weighted);
      const start = new Date();
      start.setUTCMonth(start.getUTCMonth() - m, 1);
      const occurred = new Date(start.getTime() + Math.floor(rnd() * 28) * DAY + (7 + Math.floor(rnd() * 10)) * H);
      if (occurred.getTime() > now - 2 * DAY) continue;
      const sev = pick(sc.sev);
      const t = (h: number) => new Date(occurred.getTime() + h * H);

      // Cheminement : plus c'est ancien, plus c'est clôturé.
      const roll = rnd();
      const stage = m >= 3 ? (roll < 0.85 ? 'closed' : 'actions') : m === 2 ? (roll < 0.55 ? 'closed' : roll < 0.85 ? 'actions' : 'approved') : roll < 0.3 ? 'closed' : roll < 0.75 ? 'actions' : 'submitted';
      const validateAfter = 2 + rnd() * (sev === V.Critical ? 4 : 30);
      const history: any[] = [
        { at: t(0.2), by: inspector, from: null, to: S.Draft },
        { at: t(0.5), by: inspector, from: S.Draft, to: S.Submitted },
      ];
      let status = S.Submitted;
      const plan: { title: string; due: Date; status: ActionStatus; done?: Date; verified?: Date }[] = [];
      if (stage !== 'submitted') {
        history.push({ at: t(validateAfter), by: supervisor, from: S.Submitted, to: S.Approved });
        status = S.Approved;
      }
      if (stage === 'actions' || stage === 'closed') {
        const n = 1 + Math.floor(rnd() * 2);
        for (let a = 0; a < n; a++) {
          const due = new Date(t(validateAfter + 24 * (3 + Math.floor(rnd() * 10))).getTime());
          if (stage === 'closed') {
            const done = new Date(due.getTime() - rnd() * 2 * DAY);
            plan.push({ title: sc.actions[a % sc.actions.length], due, status: ActionStatus.Verified, done, verified: new Date(done.getTime() + 20 * H) });
          } else {
            const late = due.getTime() < now;
            const finished = rnd() < 0.5 && (!late || rnd() < 0.5);
            plan.push({ title: sc.actions[a % sc.actions.length], due, status: finished ? ActionStatus.Done : ActionStatus.Open, done: finished ? new Date(Math.min(due.getTime(), now - DAY)) : undefined });
          }
        }
        history.push({ at: t(validateAfter + 1), by: supervisor, from: S.Approved, to: S.ActionsInProgress, comment: 'Action corrective ajoutée' });
        status = S.ActionsInProgress;
      }
      if (stage === 'closed') {
        const lastVerified = Math.max(...plan.map((p) => p.verified!.getTime()));
        history.push({ at: new Date(lastVerified), by: supervisor, from: S.ActionsInProgress, to: S.Verification, comment: 'Toutes les actions correctives sont vérifiées' });
        history.push({ at: new Date(lastVerified + (4 + rnd() * 40) * H), by: hse, from: S.Verification, to: S.Closed });
        status = S.Closed;
      }
      if (history.some((h) => h.at.getTime() > now)) continue;

      const doc = await incidents.create({
        reference: await service.nextReference(occurred.getFullYear()),
        title: `${sc.titles[Math.floor(rnd() * sc.titles.length)]}`,
        description: `Constaté lors d'une inspection de routine. Zone sécurisée en attendant le traitement.`,
        type: sc.type,
        severity: sev,
        status,
        place: pick(sc.places),
        siteId: site._id,
        location: { type: 'Point', coordinates: [site.lng + (rnd() - 0.5) * 0.02, site.lat + (rnd() - 0.5) * 0.02] },
        reporterId: inspector,
        occurredAt: occurred,
        clientUuid: `hist-${m}-${k}`,
        history,
      });
      for (const p of plan) {
        const created = new Date(history.find((h) => h.to === S.ActionsInProgress).at);
        const events: any[] = [{ at: created, by: supervisor, event: 'created' }];
        if (p.done) events.push({ at: p.done, by: inspector, event: 'done', comment: 'Réalisé, photo jointe.' });
        if (p.verified) events.push({ at: p.verified, by: supervisor, event: 'verified' });
        await actions.create({
          incidentId: doc._id, title: p.title, description: '', assigneeId: inspector, dueDate: p.due, status: p.status,
          fromAi: rnd() < 0.6, createdBy: supervisor, completionNote: p.done ? 'Réalisé, photo jointe.' : '', proof: null,
          completedAt: p.done ?? null, verifiedAt: p.verified ?? null,
          overdueNotifiedAt: p.status === ActionStatus.Open && p.due.getTime() < now ? new Date() : null,
          escalatedAt: p.status === ActionStatus.Open && p.due.getTime() < now - 3 * DAY ? new Date() : null,
          history: events, createdAt: created,
        });
        madeActions++;
      }
      made++;
    }
  }
  console.log(`+ ${made} incidents d'historique (6 mois) et ${madeActions} actions correctives`);
  await app.close();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
