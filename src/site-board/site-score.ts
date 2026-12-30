/**
 * Note de sécurité d'un site pour un mois, sur 100. Règles simples, affichées telles quelles à l'écran.
 * Un signalement mineur ou un presque-accident n'enlève aucun point : signaler ne doit jamais coûter.
 * Points proposés par DerrickSafe, à confirmer par ETAP.
 */
export const SCORE_RULES = {
  critical: 20, high: 10, medium: 3, incidentsMax: 50,
  lateAction: 5, actionsMax: 30,
  inspectionsMax: 20, noInspection: 10,
  good: 85, watch: 65,
} as const;

export type ScoreLevel = 'good' | 'watch' | 'poor';

export interface MonthFacts {
  /** Signalements du mois par gravité, presque-accidents à part. */
  critical: number; high: number; medium: number; minor: number;
  /** Actions correctives dont l'échéance était passée à la fin du mois (ou maintenant). */
  lateActions: number;
  /** Inspections à faire dans le mois et dont la date est passée ; faites à temps parmi elles ; faites dans le mois, prévues ou non. */
  inspectionsDue: number; inspectionsOnTime: number; inspectionsDone: number;
  /** Autre preuve que le site a travaillé : un permis commencé. */
  permits: number;
  ended: boolean;
}

export interface ScorePart { key: 'incidents' | 'actions' | 'inspections'; lost: number; max: number }
export interface Score {
  /** null : rien ne s'est passé ce mois-là, une note ne voudrait rien dire. */
  score: number | null;
  level: ScoreLevel | null;
  parts: ScorePart[];
  facts: MonthFacts;
}

export const levelOf = (score: number): ScoreLevel => (score >= SCORE_RULES.good ? 'good' : score >= SCORE_RULES.watch ? 'watch' : 'poor');

export function scoreMonth(f: MonthFacts): Score {
  const R = SCORE_RULES;
  const parts: ScorePart[] = [
    { key: 'incidents', lost: Math.min(R.incidentsMax, f.critical * R.critical + f.high * R.high + f.medium * R.medium), max: R.incidentsMax },
    { key: 'actions', lost: Math.min(R.actionsMax, f.lateActions * R.lateAction), max: R.actionsMax },
    {
      key: 'inspections', max: R.inspectionsMax,
      lost: f.inspectionsDue ? Math.round(R.inspectionsMax * (1 - f.inspectionsOnTime / f.inspectionsDue)) : f.ended && !f.inspectionsDone ? R.noInspection : 0,
    },
  ];
  const quiet = !(f.critical + f.high + f.medium + f.minor + f.lateActions + f.inspectionsDue + f.inspectionsDone + f.permits);
  if (quiet) return { score: null, level: null, parts: [], facts: f };
  const score = 100 - parts.reduce((n, p) => n + p.lost, 0);
  return { score, level: levelOf(score), parts, facts: f };
}
