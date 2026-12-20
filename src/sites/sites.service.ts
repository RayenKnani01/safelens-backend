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
  async matchText(text: string): Promise<SiteResponse | null> {
    const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’']/g, ' ');
    const t = ` ${norm(text).replace(/[^a-z0-9]+/g, ' ')} `;
    if (!t.trim()) return null;
    const stop = new Set(['champ', 'de', 'd', 'du', 'la', 'le', 'el', 'des', 'offshore', 'terminal', 'usine', 'traitement', 'gaz', 'raffinerie', 'siege', 'site']);
    const hits = (await this.list()).filter((s) => {
      const words = norm(s.name).replace(/\(.*?\)/g, ' ').split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !stop.has(w));
      const code = s.code ? norm(s.code) : '';
      return words.some((w) => t.includes(` ${w} `)) || (code.length >= 3 && t.includes(` ${code} `));
    });
    return hits.length === 1 ? hits[0] : null;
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
