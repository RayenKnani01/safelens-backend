import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PermitType } from '../permits/permit.catalog';
import { SettingsService } from '../settings/settings.service';
import { SiteKind } from '../sites/site.schema';
import { SiteResponse, SitesService } from '../sites/sites.service';
import { FORECAST_DAYS, OpenMeteoClient, Point } from './open-meteo.client';
import { assess, betterSlot, between, dayOf, episode, Episode, Hazard, HAZARDS, HourRisk, Level, levelOf, Reading, risksFor, WorkRisk } from './weather.rules';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** Les prévisions changent quelques fois par jour : une demande par demi-heure suffit. */
export const REFRESH_MS = 30 * MIN;
const RETRY_MS = 5 * MIN;
/** Une prévision plus vieille ne sert plus à prévenir ; elle reste affichée avec son heure. */
export const TOO_OLD_MS = 12 * HOUR;
/** Un essai oublié s'arrête tout seul. */
export const REPLAY_MS = 60 * MIN;

export interface Replay { day: string; id: string; startedAt: Date; until: Date }
export interface DaySummary { day: string; level: Level; tempMax: number; gustMax: number; episodes: Episode[] }
export interface SiteWeather {
  siteId: string; siteName: string; kind: SiteKind;
  now: HourRisk | null;
  days: DaySummary[];
}
/** Météo gardée avec un signalement. */
export interface WeatherAt {
  at: Date; temp: number; humidity: number; wind: number; gust: number; dust: number | null; heat: Level; windLevel: Level; sand: Level; work: number;
}

/** La même, envoyée au téléphone et au site : `work` a la forme de la météo des sites. */
export type IncidentWeatherResponse = Omit<WeatherAt, 'work'> & { work: { moderate: number } };

/** Prévision de chaque site, gardée en mémoire et relue toutes les 30 minutes. */
@Injectable()
export class WeatherService {
  private readonly log = new Logger(WeatherService.name);
  private hours = new Map<string, HourRisk[]>();
  private updatedAt: Date | null = null;
  private triedAt = 0;
  private loading: Promise<void> | null = null;
  private replaying: (Replay & { readings: Map<string, Reading[]> }) | null = null;
  private limit = 0;
  private readings = new Map<string, Reading[]>();
  /** Météo passée déjà demandée, par lieu et par jour. */
  private readonly seen = new Map<string, HourRisk[]>();

  constructor(
    private readonly client: OpenMeteoClient,
    private readonly sites: SitesService,
    private readonly settings: SettingsService,
  ) {}

  get enabled() { return this.client.enabled; }
  get updated() { return this.updatedAt; }

  get replay(): Replay | null {
    if (this.replaying && this.replaying.until.getTime() <= Date.now()) this.stopReplay();
    if (!this.replaying) return null;
    const { readings: _, ...r } = this.replaying;
    return r;
  }

  /** Relit la prévision si elle a plus d'une demi-heure. Sans réseau, garde la précédente. */
  async refresh(force = false): Promise<void> {
    if (!this.client.enabled) return;
    const now = Date.now();
    const due = force || now - (this.updatedAt?.getTime() ?? 0) >= REFRESH_MS;
    if (due && (force || now - this.triedAt >= RETRY_MS)) {
      this.loading ??= this.load().finally(() => (this.loading = null));
      await this.loading;
    }
    await this.assessAll();
  }

  private async load() {
    this.triedAt = Date.now();
    try {
      const sites = (await this.sites.list()).filter(located);
      if (!sites.length) return;
      const all = await this.client.forecast(sites);
      this.readings = new Map(sites.map((s, i) => [s.id, all[i]]));
      this.updatedAt = new Date();
      this.limit = 0; // à réévaluer
    } catch (e) {
      this.log.warn(`Prévision non reçue : ${(e as Error).message}`);
    }
  }

  /** Les niveaux dépendent de la limite de vent choisie par l'administrateur. */
  private async assessAll() {
    const limit = (await this.settings.get()).windLimit;
    const source = this.replay ? this.replaying!.readings : this.readings;
    if (limit === this.limit && this.assessedFrom === source) return;
    this.hours = new Map([...source].map(([id, l]) => [id, l.map((r) => assess(r, limit))]));
    this.limit = limit;
    this.assessedFrom = source;
  }
  private assessedFrom: Map<string, Reading[]> | null = null;

  get windLimit() { return this.limit; }

  async sitesWeather(now = new Date()): Promise<SiteWeather[]> {
    await this.refresh();
    return (await this.sites.list()).filter((s) => this.hours.has(s.id)).map((s) => this.view(s, now));
  }

  async siteWeather(id: string, now = new Date()): Promise<SiteWeather & { hours: HourRisk[] }> {
    await this.refresh();
    const s = (await this.sites.list()).find((x) => x.id === id);
    if (!s) throw new NotFoundException('Site introuvable');
    const hours = this.hours.get(id);
    if (!hours) throw new ServiceUnavailableException(located(s) ? 'La météo n’est pas encore disponible. Réessayez dans quelques minutes.' : 'Ce site n’a pas de position : la météo est inconnue.');
    return { ...this.view(s, now), hours: hours.filter((h) => h.at.getTime() + HOUR > now.getTime()) };
  }

  private view(s: SiteResponse, now: Date): SiteWeather {
    const hours = this.hours.get(s.id) ?? [];
    return { siteId: s.id, siteName: s.name, kind: s.kind, now: hours.find((h) => h.at <= now && h.at.getTime() + HOUR > now.getTime()) ?? null, days: this.days(hours, now) };
  }

  /** Aujourd'hui ne compte que les heures qui restent. */
  private days(hours: HourRisk[], now: Date): DaySummary[] {
    const by = new Map<string, HourRisk[]>();
    for (const h of hours) if (h.at.getTime() + HOUR > now.getTime()) by.set(dayOf(h.at), [...(by.get(dayOf(h.at)) ?? []), h]);
    return [...by].map(([day, l]) => summary(day, l));
  }

  /** Journée entière d'un site, heures passées comprises. */
  wholeDay(siteId: string, day: string): DaySummary | null {
    const l = (this.hours.get(siteId) ?? []).filter((h) => dayOf(h.at) === day);
    return l.length ? summary(day, l) : null;
  }

  fresh(now = Date.now()): boolean {
    return !!this.replaying || (!!this.updatedAt && now - this.updatedAt.getTime() < TOO_OLD_MS);
  }

  /** Dangers prévus pendant un travail. Sans prévision (créneau passé ou trop lointain) : vide. */
  risks(type: PermitType, siteId: string, from: Date, to: Date): WorkRisk[] {
    return this.fresh() ? risksFor(type, between(this.hours.get(siteId) ?? [], from, to)) : [];
  }

  async check(type: PermitType, siteId: string, from: Date, to: Date, now = new Date()) {
    if (to <= from) throw new BadRequestException('L’heure de fin doit être après l’heure de début');
    await this.refresh();
    const hours = this.fresh() ? (this.hours.get(siteId) ?? []) : [];
    const end = hours.length ? new Date(hours[hours.length - 1].at.getTime() + HOUR) : null;
    // Créneau au-delà de la prévision : on ne dit pas « rien à signaler », on dit qu'on ne sait pas encore.
    const known = !!end && from < end && to.getTime() > hours[0].at.getTime();
    return { known, until: end, risks: this.risks(type, siteId, from, to), better: known ? betterSlot(type, hours, from, to, now) : null };
  }

  // ---------- météo d'un moment passé ----------

  /** Vraie météo à un endroit et à une heure donnés ; jamais celle d'un essai. */
  async at(p: Point, when: Date): Promise<WeatherAt | null> {
    if (!this.client.enabled) return null;
    const day = dayOf(when);
    const key = `${p.lat.toFixed(1)}:${p.lng.toFixed(1)}:${day}`;
    let hours = this.seen.get(key);
    if (!hours) {
      const [list] = await this.client.past([p], day, day);
      hours = list.map((r) => assess(r));
      // Le jour même, la suite de la journée peut encore changer : on ne garde que les jours terminés.
      if (day < dayOf(new Date())) this.seen.set(key, hours);
      if (this.seen.size > 500) this.seen.delete(this.seen.keys().next().value!);
    }
    const h = hours.reduce<HourRisk | null>((best, x) => (!best || Math.abs(+x.at - +when) < Math.abs(+best.at - +when) ? x : best), null);
    if (!h || Math.abs(+h.at - +when) > HOUR) return null;
    return { at: h.at, temp: h.temp, humidity: h.humidity, wind: h.wind, gust: h.gust, dust: h.dust, heat: h.heat, windLevel: h.windLevel, sand: h.sand, work: h.work.moderate };
  }

  // ---------- essai avec un vrai jour passé ----------

  /** Rejoue la météo d'un jour passé comme si c'était aujourd'hui, pour voir les alertes hors saison. */
  async startReplay(day: string): Promise<Replay> {
    if (!this.client.enabled) throw new ServiceUnavailableException('La météo est désactivée sur ce serveur');
    const today = dayOf(new Date());
    const from = Date.parse(day);
    if (Number.isNaN(from) || day < '2023-01-01' || from > Date.parse(today) - (FORECAST_DAYS + 5) * DAY) {
      throw new BadRequestException('Choisissez un jour entre le 1er janvier 2023 et il y a 10 jours');
    }
    const sites = (await this.sites.list()).filter(located);
    const last = new Date(from + (FORECAST_DAYS - 1) * DAY).toISOString().slice(0, 10);
    const all = await this.client.past(sites, day, last).catch((e) => {
      throw new ServiceUnavailableException(`Météo de ce jour non reçue : ${(e as Error).message}`);
    });
    const shift = Date.parse(today) - from; // des jours entiers : les heures restent les mêmes (pas de changement d'heure en Tunisie)
    const now = new Date();
    this.replaying = {
      day, id: randomUUID(), startedAt: now, until: new Date(now.getTime() + REPLAY_MS),
      readings: new Map(sites.map((s, i) => [s.id, all[i].map((r) => ({ ...r, at: new Date(r.at.getTime() + shift) }))])),
    };
    await this.assessAll();
    return this.replay!;
  }

  stopReplay() {
    this.replaying = null;
    this.assessedFrom = null;
    this.hours = new Map([...this.readings].map(([id, l]) => [id, l.map((r) => assess(r, this.limit || undefined))]));
  }
}

export const located = <T extends { lat: number | null; lng: number | null }>(s: T): s is T & Point => s.lat !== null && s.lng !== null;

function summary(day: string, l: HourRisk[]): DaySummary {
  return {
    day, level: Math.max(...l.flatMap((h) => HAZARDS.map((z: Hazard) => levelOf(h, z)))) as Level,
    tempMax: Math.max(...l.map((h) => h.temp)), gustMax: Math.max(...l.map((h) => h.gust)),
    episodes: HAZARDS.flatMap((z) => episode(l, z) ?? []),
  };
}
