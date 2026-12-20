import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Site, SiteKind } from './site.schema';
import { TUNISIA_SITES } from './tunisia-sites';

export interface SiteResponse {
  id: string;
  name: string;
  code: string | null;
  kind: SiteKind;
  location: string | null;
  operator: string | null;
  lat: number | null;
  lng: number | null;
  approximate: boolean;
  /** Distance au point demandé (km), si ?lat&lng. */
  distanceKm?: number;
}

/** Distance à vol d'oiseau (formule de haversine), en km. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

@Injectable()
export class SitesService implements OnApplicationBootstrap {
  private readonly log = new Logger(SitesService.name);

  /** Noms des sites par id (petite table, gardée en mémoire pour les réponses d'incidents). */
  private names = new Map<string, string>();

  constructor(@InjectModel(Site.name) private readonly sites: Model<Site>) {}

  name(id: string | null | undefined): string | null {
    return id ? (this.names.get(String(id)) ?? null) : null;
  }

  private async refreshNames() {
    const docs = (await this.sites.find({}).exec()) as any[];
    this.names = new Map(docs.map((d) => [String(d._id), d.name as string]));
  }

  /** Au démarrage : ajoute les sites tunisiens connus qui manquent. */
  async onApplicationBootstrap() {
    const n = await this.seed().catch((e) => {
      this.log.warn(`Sites non initialisés : ${e.message}`);
      return 0;
    });
    if (n) this.log.log(`${n} site(s) ajouté(s)`);
    await this.refreshNames().catch(() => undefined);
  }

  /** Sites actifs ; triés du plus proche au plus loin si une position est donnée, sinon par nom. */
  async list(near?: { lat: number; lng: number }): Promise<SiteResponse[]> {
    const docs = (await this.sites.find({ active: true }).exec()) as any[];
    for (const d of docs) this.names.set(String(d._id), d.name);
    const out = docs.map((d) => this.toResponse(d));
    if (!near) return out.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    for (const s of out) if (s.lat != null && s.lng != null) s.distanceKm = Math.round(distanceKm(near, { lat: s.lat, lng: s.lng }) * 10) / 10;
    return out.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
  }

  /**
   * Site cité dans un texte libre (transcription, lieu) : nom significatif ou code, sans accents ni casse.
   * « borma », « El Borma » → Champ d'El Borma ; « Miskar » → Champ de Miskar. Retourne null si rien ou ambigu.
   */
  /**
   * Site cité dans un texte (note transcrite, lieu), même mal orthographié par la transcription :
   * « El Borna », « Achtart », « Miskhar »… Retourne le site le plus proche, ou null si aucun
   * ou si deux sites sont aussi proches.
   */
  async matchText(text: string): Promise<SiteResponse | null> {
    let src = text ?? '';
    for (const [ar, lat] of ARABIC_ALIASES) src = src.split(ar).join(` ${lat} `);
    const tokens = words(src);
    if (!tokens.length) return null;
    // Mots seuls et mots collés deux à deux (« el borma » → « elborma », « ash tart » → « ashtart »).
    const candidates = [...tokens, ...tokens.slice(1).map((w, i) => tokens[i] + w)].map(phonetic);
    let best: { site: SiteResponse; dist: number } | null = null;
    let tie = false;
    for (const site of await this.list()) {
      const keys = words(site.name.replace(/\(.*?\)/g, ' ')).filter((w) => w.length >= 4 && !STOP.has(w)).map(phonetic);
      let dist = Infinity;
      if (site.code && site.code.length >= 3 && tokens.includes(site.code.toLowerCase())) dist = 0;
      for (const k of keys) {
        const allowed = k.length <= 4 ? 0 : k.length <= 6 ? 1 : 2;
        for (const c of candidates) {
          if (Math.abs(c.length - k.length) > allowed) continue;
          const d = levenshtein(c, k);
          if (d <= allowed && d < dist) dist = d;
        }
      }
      if (dist === Infinity) continue;
      if (!best || dist < best.dist) {
        best = { site, dist };
        tie = false;
      } else if (dist === best.dist) tie = true;
    }
    return best && !tie ? best.site : null;
  }

  async exists(id: string): Promise<boolean> {
    const d = (await this.sites.findById(id).exec()) as any;
    if (d) this.names.set(String(d._id), d.name);
    return !!d && d.active !== false;
  }

  /** Ajoute les sites connus qui manquent (idempotent ; ne modifie pas un site existant). */
  async seed(): Promise<number> {
    let added = 0;
    for (const s of TUNISIA_SITES) {
      if (await this.sites.findOne({ name: s.name }).exec()) continue;
      await this.sites.create({ ...s, active: true });
      added++;
    }
    return added;
  }

  private toResponse(d: any): SiteResponse {
    return {
      id: String(d._id),
      name: d.name,
      code: d.code ?? null,
      kind: d.kind ?? SiteKind.Field,
      location: d.location ?? null,
      operator: d.operator ?? null,
      lat: d.lat ?? null,
      lng: d.lng ?? null,
      approximate: d.approximate ?? true,
    };
  }
}

/** Mots qui ne désignent pas un site précis. */
const STOP = new Set([
  'champ', 'offshore', 'terminal', 'usine', 'traitement', 'raffinerie', 'siege', 'site', 'etap', 'sidi', 'saida',
]);

/** Noms des sites tels que Whisper les écrit en arabe. */
const ARABIC_ALIASES: [string, string][] = [
  ['البرمة', 'borma'], ['البرمه', 'borma'], ['نوارة', 'nawara'], ['صبرية', 'sabria'], ['الزاوية', 'ezzaouia'],
  ['عشترت', 'ashtart'], ['ميسكار', 'miskar'], ['مسكار', 'miskar'], ['حسدربعل', 'hasdrubal'], ['الصخيرة', 'skhira'],
  ['قابس', 'gabes'], ['بنزرت', 'bizerte'], ['شوش السعيدة', 'chouech'], ['سيدي الإيتايم', 'itayem'],
];

function words(s: string): string[] {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Rapproche les graphies d'un même son : ch/sh → s, ou → u, k/q/c → k, lettres doublées… */
function phonetic(w: string): string {
  return w
    .replace(/^(el|al)(?=[a-z]{4,})/, '')
    .replace(/ph/g, 'f')
    .replace(/[cs]h/g, 's')
    .replace(/kh|gh/g, 'k')
    .replace(/ou/g, 'u')
    .replace(/[qc]/g, 'k')
    .replace(/[yi]/g, 'i')
    .replace(/h/g, '')
    .replace(/(.)\1+/g, '$1');
}

function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
