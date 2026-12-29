/**
 * Règles du permis de travail, écrites pour DerrickSafe à partir de guides publics :
 *  - HSE (Royaume-Uni), HSG250 « Guidance on permit-to-work systems » : affichage, suspension, travaux simultanés, restitution ;
 *  - OSHA 29 CFR 1910.146 : atmosphère dangereuse hors de 19,5–23,5 % d'oxygène, ou gaz inflammable au-dessus de 10 % de la LIE ;
 *  - OSHA 29 CFR 1915.11 : 22 % d'oxygène au maximum pour un travail à chaud ;
 *  - NIOSH Pocket Guide : H2S 10 ppm (plafond), CO 35 ppm.
 * ETAP doit les remplacer par sa propre procédure avant un usage réel.
 */
export enum PermitType {
  HotWork = 'hot_work',
  ConfinedSpace = 'confined_space',
  Height = 'height',
  Excavation = 'excavation',
  Electrical = 'electrical',
  Lifting = 'lifting',
  ColdWork = 'cold_work',
}

export interface CheckItem {
  key: string;
  text: string;
  /** Un point critique doit être fait : « sans objet » n'est pas accepté. */
  critical: boolean;
}

export interface PermitRule {
  type: PermitType;
  label: string;
  hint: string;
  /** Mesure de gaz obligatoire avant de commencer ou de reprendre. */
  gasTest: boolean;
  /** Deuxième signature, par le responsable HSE. */
  hseApproval: boolean;
  /** Le demandeur doit décrire les consignations. */
  isolation: boolean;
  checks: CheckItem[];
  closing: CheckItem[];
}

/** Durée maximale d'un permis : un poste de travail. Au-delà, on en demande un nouveau. */
export const MAX_HOURS = 12;
/** Le travail peut commencer un peu avant l'heure prévue. */
export const EARLY_START_MIN = 30;
/** Une mesure de gaz plus ancienne ne permet pas de commencer. */
export const GAS_MAX_AGE_MIN = 60;
/** Rappel avant la fin de validité. */
export const REMIND_BEFORE_MIN = 30;

export interface GasLimits { o2Min: number; o2Max: number; lelMax: number; h2sMax: number; coMax: number }
const LIMITS: GasLimits = { o2Min: 19.5, o2Max: 23.5, lelMax: 10, h2sMax: 10, coMax: 35 };
export const gasLimits = (type: PermitType): GasLimits => (type === PermitType.HotWork ? { ...LIMITS, o2Max: 22 } : LIMITS);

export interface GasReading { o2: number; lel: number; h2s: number; co: number }

/** Raisons pour lesquelles une mesure interdit le travail ; vide si tout est dans les limites. */
export function gasProblems(type: PermitType, g: GasReading): string[] {
  const l = gasLimits(type);
  const n = (v: number) => String(v).replace('.', ',');
  const out: string[] = [];
  if (g.o2 < l.o2Min) out.push(`oxygène trop bas (${n(g.o2)} %, minimum ${n(l.o2Min)} %)`);
  if (g.o2 > l.o2Max) out.push(`oxygène trop haut (${n(g.o2)} %, maximum ${n(l.o2Max)} %)`);
  if (g.lel >= l.lelMax) out.push(`gaz inflammable (${n(g.lel)} % de la LIE, limite ${n(l.lelMax)} %)`);
  if (g.h2s >= l.h2sMax) out.push(`H2S (${n(g.h2s)} ppm, limite ${n(l.h2sMax)} ppm)`);
  if (g.co >= l.coMax) out.push(`monoxyde de carbone (${n(g.co)} ppm, limite ${n(l.coMax)} ppm)`);
  return out;
}

const must = (key: string, text: string): CheckItem => ({ key, text, critical: true });
const may = (key: string, text: string): CheckItem => ({ key, text, critical: false });

const COMMON = [
  must('ppe', 'EPI adaptés portés par toute l’équipe'),
  must('briefing', 'Dangers et consignes expliqués à toute l’équipe'),
  must('emergency', 'Moyen d’alerte et point de rassemblement connus de tous'),
  may('marking', 'Zone balisée, accès contrôlé'),
];
const CLOSING = [
  must('people', 'Toute l’équipe est sortie de la zone'),
  must('clean', 'Zone nettoyée, outils et déchets enlevés'),
  may('guards', 'Protections et garde-corps remis en place'),
  may('isolation_off', 'Consignations levées, ou signalées au superviseur'),
];

export const PERMIT_RULES: PermitRule[] = [
  {
    type: PermitType.HotWork, label: 'Travail à chaud', hint: 'Soudage, meulage, découpe, flamme nue', gasTest: true, hseApproval: true, isolation: false,
    checks: [...COMMON,
      must('flammables', 'Matières inflammables éloignées ou protégées'),
      must('extinguisher', 'Extincteur en état à portée de main'),
      must('fire_watch', 'Surveillant incendie désigné, jusqu’à 30 minutes après la fin'),
      may('drains', 'Caniveaux et ouvertures couverts')],
    closing: [...CLOSING, must('fire_watch_done', 'Surveillance incendie faite pendant 30 minutes après la fin')],
  },
  {
    type: PermitType.ConfinedSpace, label: 'Espace confiné', hint: 'Cuve, réservoir, fosse, regard', gasTest: true, hseApproval: true, isolation: true,
    checks: [...COMMON,
      must('vented', 'Espace vidangé, isolé et ventilé'),
      must('attendant', 'Surveillant présent à l’entrée en permanence'),
      must('rescue', 'Plan et matériel de secours prêts'),
      must('comms', 'Communication avec l’intérieur testée')],
    closing: CLOSING,
  },
  {
    type: PermitType.Height, label: 'Travail en hauteur', hint: 'Échafaudage, nacelle, toiture, derrick', gasTest: false, hseApproval: false, isolation: false,
    checks: [...COMMON,
      must('harness', 'Harnais et points d’ancrage contrôlés'),
      must('below', 'Accès interdit sous les travaux'),
      may('scaffold', 'Échafaudage ou nacelle vérifié et étiqueté'),
      may('weather', 'Vent et météo compatibles')],
    closing: CLOSING,
  },
  {
    type: PermitType.Excavation, label: 'Excavation', hint: 'Tranchée, fouille, terrassement', gasTest: false, hseApproval: false, isolation: false,
    checks: [...COMMON,
      must('networks', 'Réseaux enterrés repérés : pipelines, électricité, eau'),
      must('access', 'Échelle ou accès sûr en place'),
      may('shoring', 'Parois blindées ou talutées')],
    closing: CLOSING,
  },
  {
    type: PermitType.Electrical, label: 'Travail électrique', hint: 'Intervention sur une installation électrique', gasTest: false, hseApproval: true, isolation: true,
    checks: [...COMMON,
      must('locked', 'Installation hors tension, cadenassée et étiquetée'),
      must('dead', 'Absence de tension vérifiée'),
      must('qualified', 'Intervenants habilités pour cette tension')],
    closing: CLOSING,
  },
  {
    type: PermitType.Lifting, label: 'Levage', hint: 'Grue, palan, chariot élévateur', gasTest: false, hseApproval: false, isolation: false,
    checks: [...COMMON,
      must('plan', 'Plan de levage et poids de la charge connus'),
      must('gear', 'Engin, élingues et crochets contrôlés'),
      must('exclusion', 'Personne sous la charge, zone d’exclusion en place'),
      must('signaller', 'Un seul chef de manœuvre désigné')],
    closing: CLOSING,
  },
  {
    type: PermitType.ColdWork, label: 'Travail à froid', hint: 'Démontage, maintenance, peinture, sans source de chaleur', gasTest: false, hseApproval: false, isolation: false,
    checks: [...COMMON,
      must('depressurized', 'Équipement dépressurisé, vidangé et isolé'),
      may('tools', 'Outils adaptés à la zone (anti-étincelles si besoin)')],
    closing: CLOSING,
  },
];

export const ruleOf = (type: PermitType): PermitRule => PERMIT_RULES.find((r) => r.type === type)!;

/**
 * Travaux simultanés à coordonner sur un même site : une source de chaleur près d'un espace confiné, d'un équipement
 * ouvert ou d'une fouille ; un levage au-dessus de n'importe quel autre chantier.
 */
export function incompatible(a: PermitType, b: PermitType): boolean {
  if (a === PermitType.Lifting || b === PermitType.Lifting) return true;
  const near = [PermitType.ConfinedSpace, PermitType.ColdWork, PermitType.Excavation];
  return (a === PermitType.HotWork && near.includes(b)) || (b === PermitType.HotWork && near.includes(a));
}
