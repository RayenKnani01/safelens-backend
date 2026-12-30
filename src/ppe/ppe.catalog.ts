/**
 * Équipements de protection individuelle suivis par DerrickSafe. Les durées viennent de guides publics :
 *  - casque : 5 ans d'usage au plus, valeur courante des fabricants (MSA, Bullard) ;
 *  - harnais : inspection détaillée au moins tous les 6 mois, HSE INDG367 ;
 *  - appareil respiratoire : examen chaque mois, HSE HSG53 ;
 *  - détecteur de gaz : essai avant chaque journée d'usage (OSHA SHIB) ; l'étalonnage suit le fabricant, 6 mois sont un point de départ.
 * La notice du fabricant et la procédure d'ETAP priment. Sans source, aucune durée n'est inventée : la personne qui remet l'EPI la choisit.
 */
export const PPE_KEYS = [
  'helmet', 'glasses', 'ear', 'gloves', 'boots', 'vest', 'coverall', 'dust_mask', 'respirator', 'harness', 'gas_detector', 'scba',
] as const;
export type PpeKey = (typeof PPE_KEYS)[number];

export interface PpeItem {
  key: PpeKey;
  label: string;
  /** Vide : taille unique. */
  sizes: string[];
  /** Suivi pièce par pièce, avec un numéro de série et des contrôles. */
  tracked: boolean;
  /** Peut resservir à quelqu'un d'autre une fois rendu en bon état. */
  reusable: boolean;
  /** À remplacer au plus tard après ce nombre de mois d'usage. */
  renewMonths: number | null;
  /** Contrôle périodique obligatoire, en mois. */
  checkMonths: number | null;
  /** À rappeler quand on le remet. */
  advice: string;
}

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i));
const CLOTHES = ['S', 'M', 'L', 'XL', 'XXL'];
const bulk = (key: PpeKey, label: string, over: Partial<PpeItem> = {}): PpeItem =>
  ({ key, label, sizes: [], tracked: false, reusable: true, renewMonths: null, checkMonths: null, advice: '', ...over });

export const PPE_ITEMS: PpeItem[] = [
  bulk('helmet', 'Casque', { renewMonths: 60, advice: 'À remplacer après tout choc, même sans trace visible' }),
  bulk('glasses', 'Lunettes de protection'),
  bulk('ear', 'Protection auditive', { reusable: false }),
  bulk('gloves', 'Gants', { sizes: range(7, 11), reusable: false }),
  bulk('boots', 'Chaussures de sécurité', { sizes: range(38, 47), reusable: false }),
  bulk('vest', 'Gilet haute visibilité', { sizes: CLOTHES }),
  bulk('coverall', 'Combinaison ignifugée', { sizes: CLOTHES }),
  bulk('dust_mask', 'Masque anti-poussière', { reusable: false }),
  bulk('respirator', 'Masque à cartouche', { sizes: ['S', 'M', 'L'], advice: 'Vérifiez la date limite de la cartouche' }),
  bulk('harness', 'Harnais', { tracked: true, checkMonths: 6, advice: 'À retirer après une chute' }),
  bulk('gas_detector', 'Détecteur de gaz portable', { tracked: true, checkMonths: 6, advice: 'Essai au gaz avant chaque journée d’usage' }),
  bulk('scba', 'Appareil respiratoire isolant', { tracked: true, checkMonths: 1, advice: 'Vérifiez la pression de la bouteille' }),
];

export const ppeOf = (key: string): PpeItem => PPE_ITEMS.find((i) => i.key === key)!;

/** Mots qui désignent un EPI dans un signalement « EPI manquant ». */
const WORDS: Partial<Record<PpeKey, RegExp>> = {
  helmet: /casque(?! anti-?bruit)/i, glasses: /lunette/i, ear: /bouchon|anti-?bruit|auditi/i, gloves: /\bgants?\b/i, boots: /chaussure|botte/i,
  vest: /gilet/i, coverall: /combinaison/i, dust_mask: /masque (anti|à pouss|ffp)/i, respirator: /cartouche/i, harness: /harnais/i, gas_detector: /détecteur/i,
};
const SEEN_BY_AI: Record<string, PpeKey> = { no_helmet: 'helmet', no_vest: 'vest' };

/** EPI manquants d'un signalement : ce que l'IA a vu sur les photos, et ce que l'agent a écrit. */
export function missingPpe(title: string, description: string, aiLabels: string[]): PpeKey[] {
  const text = `${title} ${description}`;
  const said = (Object.keys(WORDS) as PpeKey[]).filter((k) => WORDS[k]!.test(text));
  return [...new Set([...aiLabels.map((l) => SEEN_BY_AI[l]).filter(Boolean), ...said])];
}
