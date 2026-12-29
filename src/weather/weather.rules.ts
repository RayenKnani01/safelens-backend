/**
 * Règles météo de DerrickSafe, tirées de guides publics :
 *  - chaleur : NIOSH 2017-127 « Heat stress: work schedules » (minutes de travail et de repos par heure, température corrigée du soleil et
 *    de l'humidité), confirmé par l'indice de chaleur d'OSHA « Using the heat index » ; eau : un verre (25 cl) toutes les 15 à 20 minutes (NIOSH).
 *    Les deux doivent être d'accord : le tableau NIOSH seul, fait pour les grosses chaleurs, alerterait dès 26 °C par temps humide ;
 *  - vent : 45 km/h (12,5 m/s), vitesse de calcul des nacelles d'extérieur (EN 280) ; 72 km/h, grues à tour hors service (CNAM R406) ;
 *  - sable : visibilité estimée d'après la poussière (D'Almeida 1986, stations sahariennes) ; seuils de 3 et 1,5 km avec rafales de 20 nœuds,
 *    d'après la définition des tempêtes de sable de l'OMM/UNDRR, simplifiée.
 * Ce sont des repères d'après une prévision, pas une mesure sur place : la limite du constructeur et le responsable du site priment.
 */
import { PermitType } from '../permits/permit.catalog';

export type Hazard = 'heat' | 'wind' | 'sand';
export const HAZARDS: Hazard[] = ['heat', 'wind', 'sand'];
/** 0 rien à signaler · 1 attention · 2 alerte · 3 danger */
export type Level = 0 | 1 | 2 | 3;

export const DEFAULT_WIND_LIMIT = 45;
export const WIND_STOP = 72;
const STORM_GUST = 37; // 20 nœuds

export interface Reading {
  at: Date;
  /** °C, %, km/h, %, µg/m³ */
  temp: number; humidity: number; wind: number; gust: number; cloud: number; day: boolean; dust: number | null;
}
/** Minutes de travail par heure ; 60 = sans pause imposée, 0 = à reporter. */
export interface WorkRest { light: number; moderate: number; heavy: number }
/** `feels` : température ressentie à l'ombre (indice de chaleur), en °C. */
export interface HourRisk extends Reading { feels: number; heat: Level; windLevel: Level; sand: Level; work: WorkRest; visibility: number | null; storm: boolean }

/** NIOSH 2017-127 : de 95 à 111 °F, minutes de travail par heure (léger, modéré, intense). */
const NIOSH: Record<number, [number, number, number]> = {
  95: [60, 60, 45], 96: [60, 60, 45], 97: [60, 60, 40], 98: [60, 60, 35], 99: [60, 60, 35], 100: [60, 45, 30], 101: [60, 40, 30], 102: [60, 35, 25],
  103: [60, 30, 20], 104: [60, 30, 20], 105: [60, 25, 15], 106: [45, 20, 0], 107: [40, 15, 0], 108: [35, 0, 0], 109: [30, 0, 0], 110: [15, 0, 0],
};
const HUMIDITY: [number, number][] = [[10, -8], [20, -4], [30, 0], [40, 3], [50, 6], [60, 9]];

/** Correction d'humidité du tableau, en °F ; il s'arrête à 10 et 60 %. */
export function humidityShift(h: number): number {
  if (h <= 10) return -8;
  if (h >= 60) return 9;
  const i = HUMIDITY.findIndex(([x]) => x >= h);
  const [[x0, y0], [x1, y1]] = [HUMIDITY[i - 1], HUMIDITY[i]];
  return y0 + ((h - x0) / (x1 - x0)) * (y1 - y0);
}

/** Température corrigée, en °F, pour un travail dehors : plein soleil, soleil voilé, ou nuit et ciel couvert. */
export function adjusted(r: Pick<Reading, 'temp' | 'humidity' | 'cloud' | 'day'>): number {
  const sun = !r.day || r.cloud >= 90 ? 0 : r.cloud < 30 ? 13 : 7;
  return Math.round((r.temp * 9) / 5 + 32 + sun + humidityShift(r.humidity));
}

export function workRest(f: number): WorkRest {
  const [light, moderate, heavy] = f < 95 ? [60, 60, 60] : f > 110 ? [0, 0, 0] : NIOSH[f];
  return { light, moderate, heavy };
}

/** Indice de chaleur du service météo américain (formule de Rothfusz), à l'ombre, en °F. */
export function heatIndex(tempC: number, r: number): number {
  const t = (tempC * 9) / 5 + 32;
  const simple = (0.5 * (t + 61 + (t - 68) * 1.2 + r * 0.094) + t) / 2;
  if (simple < 80) return simple;
  let v = -42.379 + 2.04901523 * t + 10.14333127 * r - 0.22475541 * t * r - 0.00683783 * t * t - 0.05481717 * r * r + 0.00122874 * t * t * r + 0.00085282 * t * r * r - 0.00000199 * t * t * r * r;
  if (r < 13 && t <= 112) v -= ((13 - r) / 4) * Math.sqrt((17 - Math.abs(t - 95)) / 17);
  if (r > 85 && t <= 87) v += ((r - 85) / 10) * ((87 - t) / 5);
  return v;
}

/** Le plus bas des deux avis : pauses NIOSH au soleil, et niveaux OSHA de l'indice de chaleur (80, 91 et 103 °F). */
export function heatLevel(w: WorkRest, index: number): Level {
  const niosh = w.moderate === 0 ? 3 : w.moderate < 60 ? 2 : w.heavy < 60 ? 1 : 0;
  return Math.min(niosh, index < 80 ? 0 : index < 91 ? 1 : index < 103 ? 2 : 3) as Level;
}
export const windLevel = (gust: number, limit = DEFAULT_WIND_LIMIT): Level => (gust >= Math.max(WIND_STOP, limit) ? 3 : gust >= limit ? 2 : 0);

/** Visibilité (km) d'après la concentration de poussière : C = 914,06 · V^-0,73 + 19,03. */
export function visibilityKm(dust: number | null): number | null {
  if (dust === null || dust <= 60) return null; // au-delà de 40 km, la relation ne vaut plus rien
  return Math.round(((dust - 19.03) / 914.06) ** (-1 / 0.73) * 10) / 10;
}

export function sandLevel(dust: number | null, gust: number): { level: Level; storm: boolean; visibility: number | null } {
  const v = visibilityKm(dust);
  const storm = gust >= STORM_GUST;
  const level: Level = v === null || v >= 3 ? 0 : v < 1.5 ? (storm ? 3 : 2) : storm ? 2 : 1;
  return { level, storm: storm && level > 0, visibility: v };
}

export function assess(r: Reading, windLimit = DEFAULT_WIND_LIMIT): HourRisk {
  const index = heatIndex(r.temp, r.humidity);
  const table = workRest(adjusted(r));
  const heat = heatLevel(table, index);
  // Sous le niveau 2, aucune pause imposée : l'affichage reste d'accord avec l'alerte.
  const work = heat >= 2 ? table : { ...table, light: 60, moderate: 60, heavy: heat ? table.heavy : 60 };
  const s = sandLevel(r.dust, r.gust);
  return { ...r, feels: Math.round((((index - 32) * 5) / 9) * 10) / 10, work, heat, windLevel: windLevel(r.gust, windLimit), sand: s.level, storm: s.storm, visibility: s.visibility };
}

export const levelOf = (h: HourRisk, hazard: Hazard): Level => (hazard === 'heat' ? h.heat : hazard === 'wind' ? h.windLevel : h.sand);
export const valueOf = (h: HourRisk, hazard: Hazard): number => (hazard === 'heat' ? h.temp : hazard === 'wind' ? h.gust : (h.visibility ?? 0));

const HOUR = 3_600_000;
const tunisDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Tunis', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Jour à Tunis, « 2026-07-26 ». */
export const dayOf = (d: Date): string => tunisDay.format(d);
export const tunisHour = (d: Date): number => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Tunis', hour: '2-digit', hourCycle: 'h23' }).format(d));

export interface Episode {
  hazard: Hazard; level: Level;
  /** Du début à la fin de l'alerte (niveau 2 ou plus ; niveau 1 s'il n'y a que cela). */
  from: Date; to: Date;
  /** Pendant ces heures-là, le niveau le plus haut. */
  worstFrom: Date; worstTo: Date;
  /** °C le plus haut, rafale la plus forte, ou visibilité la plus basse (km). */
  peak: number;
  /** Chaleur : minutes de travail modéré par heure au pire moment. */
  work: number | null;
  storm: boolean;
}

/** Résumé d'un danger sur une suite d'heures ; null s'il n'y a rien à signaler. */
export function episode(hours: HourRisk[], hazard: Hazard): Episode | null {
  const level = Math.max(0, ...hours.map((h) => levelOf(h, hazard))) as Level;
  if (!level) return null;
  const floor = Math.min(level, 2);
  const span = (min: number) => {
    const l = hours.filter((h) => levelOf(h, hazard) >= min);
    return [l[0].at, new Date(l[l.length - 1].at.getTime() + HOUR)] as const;
  };
  const [from, to] = span(floor), [worstFrom, worstTo] = span(level);
  const values = hours.filter((h) => levelOf(h, hazard) >= floor).map((h) => valueOf(h, hazard));
  return {
    hazard, level, from, to, worstFrom, worstTo, peak: hazard === 'sand' ? Math.min(...values) : Math.max(...values),
    work: hazard === 'heat' ? Math.min(...hours.map((h) => h.work.moderate)) : null,
    storm: hazard === 'sand' && hours.some((h) => h.storm),
  };
}

/** Effet d'un danger sur un type de travaux : arrêter, prendre des précautions, ou rien. */
export function effectOn(type: PermitType, hazard: Hazard, level: Level): 'stop' | 'care' | null {
  if (level < 2) return null;
  const exposed = type === PermitType.Height || type === PermitType.Lifting;
  if (hazard === 'heat') return 'care';
  if (hazard === 'wind') return exposed ? 'stop' : level === 3 && type !== PermitType.ConfinedSpace ? 'care' : null;
  if (exposed || (level === 3 && type !== PermitType.ConfinedSpace)) return 'stop';
  return 'care';
}

export interface WorkRisk extends Episode { effect: 'stop' | 'care' }
export function risksFor(type: PermitType, hours: HourRisk[]): WorkRisk[] {
  return HAZARDS.flatMap((hz) => {
    const e = episode(hours, hz);
    const effect = e && effectOn(type, hz, e.level);
    return e && effect ? [{ ...e, effect }] : [];
  }).sort((a, b) => Number(b.effect === 'stop') - Number(a.effect === 'stop') || b.level - a.level);
}

/** Heures qui recoupent un créneau. */
export const between = (hours: HourRisk[], from: Date, to: Date): HourRisk[] =>
  hours.filter((h) => h.at.getTime() + HOUR > from.getTime() && h.at < to);

/**
 * Prochain créneau de même durée où ces travaux ne risquent rien, sinon le premier qui risque nettement moins.
 * De jour seulement (5 h – 21 h) ; null si la prévision n'offre rien de mieux.
 */
export function betterSlot(type: PermitType, hours: HourRisk[], from: Date, to: Date, now: Date): { from: Date; to: Date; clear: boolean } | null {
  const score = (r: WorkRisk[]) => (r.some((x) => x.effect === 'stop') ? 10 : 0) + Math.max(0, ...r.map((x) => x.level));
  const current = score(risksFor(type, between(hours, from, to)));
  if (!current || !hours.length) return null;
  const length = to.getTime() - from.getTime();
  const end = hours[hours.length - 1].at.getTime() + HOUR;
  let fallback: { from: Date; to: Date; clear: boolean; score: number } | null = null;
  for (const h of hours) {
    const a = h.at, b = new Date(a.getTime() + length);
    if (a.getTime() < now.getTime() + HOUR || b.getTime() > end) continue;
    if (tunisHour(a) < 5 || dayOf(new Date(b.getTime() - 1)) !== dayOf(a) || tunisHour(new Date(b.getTime() - 1)) >= 21) continue;
    const s = score(risksFor(type, between(hours, a, b)));
    if (!s) return { from: a, to: b, clear: true };
    if (s < current && (!fallback || s < fallback.score)) fallback = { from: a, to: b, clear: false, score: s };
  }
  return fallback && { from: fallback.from, to: fallback.to, clear: false };
}

// ---------- textes des alertes (français, comme les autres notifications) ----------

const h = (d: Date) => `${tunisHour(d) || 0} h`;
const n = (v: number) => String(Math.round(v * 10) / 10).replace('.', ',');
/** « de 11 h à 17 h », « jusqu'à minuit ». */
export function hoursText(from: Date, to: Date): string {
  const end = tunisHour(to) === 0 ? 'minuit' : h(to);
  return to.getTime() - from.getTime() >= 23 * HOUR ? 'toute la journée' : `de ${h(from)} à ${end}`;
}

export const HAZARD_TITLE = (e: Episode): string =>
  e.hazard === 'heat' ? (e.level === 3 ? 'Chaleur dangereuse' : 'Forte chaleur')
    : e.hazard === 'wind' ? (e.level === 3 ? 'Vent très violent' : 'Vent fort')
      : e.storm ? 'Tempête de sable' : 'Brume de sable';

export function adviceText(e: Episode): string {
  if (e.hazard === 'heat') {
    const water = 'Un verre d’eau toutes les 15 à 20 minutes.';
    if (e.level === 3) return `Jusqu’à ${n(e.peak)} °C. ${e.from < e.worstFrom ? `Pauses à l’ombre dès ${h(e.from)}. ` : ''}${cap(hoursText(e.worstFrom, e.worstTo))}, reportez les travaux physiques. ${water}`;
    // 38 °C et plein soleil : plus de travail physique au soleil, même si l'air sec reste supportable à l'ombre.
    if (!e.work) return `Jusqu’à ${n(e.peak)} °C. Au plus chaud, pas de travail physique au soleil ; pauses fréquentes à l’ombre. ${water}`;
    return `Jusqu’à ${n(e.peak)} °C. Par heure : ${e.work} min de travail, ${60 - e.work} min de pause à l’ombre. ${water}`;
  }
  if (e.hazard === 'wind') return `Rafales jusqu’à ${n(e.peak)} km/h. Pas de levage ni de travail en hauteur.${e.level === 3 ? ' Arrimez ce qui peut s’envoler, éloignez-vous des échafaudages.' : ''}`;
  return `Visibilité réduite à ${n(e.peak)} km. Masque et lunettes fermées.${e.storm ? ' Pas de levage ni de travail en hauteur, roulez au pas.' : ''}${e.level === 3 ? ' Restez à l’abri si possible.' : ''}`;
}
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
