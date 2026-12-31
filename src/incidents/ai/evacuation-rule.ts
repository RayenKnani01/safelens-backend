import { EmergencyKind } from '../../emergencies/emergency.schema';
import { IncidentType, Severity } from '../incident.enums';

/** `\b` ignore les lettres accentuées (« éteint ») : un mot commence et finit là où il n'y a plus de lettre. */
const words = (list: string) => new RegExp(`(?<!\\p{L})(?:${list})(?!\\p{L})`, 'giu');
/** Mots du gaz, en français, en anglais et en arabe (écriture tunisienne comprise ; l'arabe colle l'article au mot). */
const GAS = new RegExp(`${words('gaz|gas|h2s|gpl|gnl|butane|propane|m[ée]thane').source}|غاز|ڨاز|قاز`, 'iu');
/** Du gaz qui s'échappe, dit en toutes lettres : l'analyse le range parfois dans « fumée » ou « autre ». */
const GAS_OUT = /(?<!\p{L})(odeurs?|fuites?|nuage|[ée]manations?|smell|leak)( forte)?( de| du| of)? (gaz|gas|h2s)(?!\p{L})|(?<!\p{L})(gas|h2s) (leak|smell|cloud)(?!\p{L})|(رائحة|ريحة|تسرب|تسريب) (ال)?(غاز|ڨاز|قاز)/iu;
/** Le danger est maîtrisé, sauf si une négation précède : « pas encore éteint ». */
const DONE = words('[ée]teinte?s?|ma[iî]tris[ée]e?s?|sous contr[oô]le|extinguished|put out|under control|تم إطفاء|طفات|تحت السيطرة');
const NOT = /(?<!\p{L})(pas|non|jamais|not|never|isn['’]t|wasn['’]t|ما|ماهيش|لم|غير|ليست?)(\s+\p{L}+){0,2}\s*$/iu;
/** Raconté après coup, ou pour s'entraîner. */
const PAST = new RegExp(`${words('hier|avant-hier|la semaine derni[eè]re|le mois dernier|yesterday|last week|exercice|simulation|drill').source}|البارح|أمس|تمرين`, 'iu');

const isOver = (said: string) => PAST.test(said) || [...said.matchAll(DONE)].some((m) => !NOT.test(said.slice(0, m.index)));

/**
 * Faut-il vider le site ? Seulement pour un danger qui s'étend : feu, fumée, gaz, fuite critique.
 * Un casque manquant ou une chute, même critique, demande du secours, pas une évacuation.
 * [said] : ce que la personne a dit ; [written] : ce que l'analyse en a tiré.
 */
export function dangerToEvacuate(i: { type: string; severity: string | null; labels: { label: string; confidence: number }[]; said: string; written: string }): EmergencyKind | null {
  if (i.severity !== Severity.High && i.severity !== Severity.Critical) return null;
  if (isOver(i.said)) return null;
  // Sans note vocale, une seule photo décide : il faut que la flamme ou la fumée y soit nette.
  const seen = (label: string) => i.labels.some((d) => d.label === label && d.confidence >= 0.5);
  const told = i.said.trim().length > 0;
  const gasOut = GAS_OUT.test(i.said);
  if (i.type === IncidentType.Fire) return told || seen('fire') || seen('smoke') ? EmergencyKind.Fire : null;
  if (gasOut && [IncidentType.Smoke, IncidentType.Leak, IncidentType.Spill, IncidentType.Other].includes(i.type as IncidentType)) return EmergencyKind.Gas;
  if (i.type === IncidentType.Smoke) return told || seen('smoke') || seen('fire') ? EmergencyKind.Fire : null;
  if (i.type === IncidentType.Leak) {
    if (GAS.test(`${i.said} ${i.written}`)) return EmergencyKind.Gas;
    return i.severity === Severity.Critical && told ? EmergencyKind.Other : null;
  }
  return null;
}

/** Distance (en largeurs de plan) en dessous de laquelle une issue est trop proche du danger. */
const TOO_CLOSE = 0.2;

/** Issues trop proches de la zone du danger. Il en reste toujours une : la plus éloignée. */
export function exitsNear(plan: { width: number; height: number } | null | undefined, exits: { x: number; y: number }[], danger: { x?: number | null; y?: number | null } | null | undefined): { x: number; y: number }[] {
  if (!plan || danger?.x == null || danger.y == null || exits.length < 2) return [];
  const far = (e: { x: number; y: number }) => Math.hypot(e.x - danger.x!, ((e.y - danger.y!) * plan.height) / plan.width);
  const near = exits.filter((e) => far(e) < TOO_CLOSE).sort((a, b) => far(a) - far(b));
  return (near.length === exits.length ? near.slice(0, -1) : near).map(({ x, y }) => ({ x, y }));
}
