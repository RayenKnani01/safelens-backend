import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PastDay } from './weather.schema';
import { dayOf, Reading } from './weather.rules';

export interface Point { lat: number; lng: number }
export const FORECAST_DAYS = 5;

const HOURLY = 'temperature_2m,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,cloud_cover,is_day';
const DAY = 86_400_000;

/**
 * Prévisions et météo passée d'Open-Meteo : gratuit et sans compte pour un usage non commercial (10 000 demandes par jour), données CC BY 4.0.
 * La poussière vient du modèle européen CAMS. Une seule demande couvre tous les sites.
 */
@Injectable()
export class OpenMeteoClient {
  readonly enabled: boolean;

  constructor(config: ConfigService) {
    this.enabled = config.get<boolean>('weatherEnabled') !== false;
  }

  /** Par point, les heures d'aujourd'hui 0 h à dans 5 jours. */
  async forecast(points: Point[]): Promise<Reading[][]> {
    return this.hours('https://api.open-meteo.com/v1/forecast', points, `forecast_days=${FORECAST_DAYS}`);
  }

  /** Heures passées, de `from` à `to` compris (« AAAA-MM-JJ »). */
  async past(points: Point[], from: string, to: string): Promise<Reading[][]> {
    const range = `start_date=${from}&end_date=${to}`;
    // Les archives ont un à deux jours de retard ; la prévision garde les derniers jours.
    if (Date.now() - Date.parse(to) < 5 * DAY) return this.hours('https://api.open-meteo.com/v1/forecast', points, range);
    // Leur serveur a des pannes : les prévisions gardées de ces jours-là prennent le relais.
    return this.hours('https://archive-api.open-meteo.com/v1/archive', points, range)
      .catch(() => this.hours('https://historical-forecast-api.open-meteo.com/v1/forecast', points, range));
  }

  /** Température maximale et plus forte rafale de chaque jour. */
  async pastDays(points: Point[], from: string, to: string): Promise<PastDay[][]> {
    const list = await this.get('https://archive-api.open-meteo.com/v1/archive', points, `daily=temperature_2m_max,wind_gusts_10m_max&start_date=${from}&end_date=${to}`, 90_000);
    return list.map(({ daily }) => daily.time.map((t: number, i: number) => ({
      d: dayOf(new Date((t + 43_200) * 1000)), t: daily.temperature_2m_max[i] ?? null, g: daily.wind_gusts_10m_max[i] ?? null,
    })));
  }

  private async hours(url: string, points: Point[], range: string): Promise<Reading[][]> {
    const [air, dust] = await Promise.all([
      this.get(url, points, `hourly=${HOURLY}&${range}`),
      // Sans la poussière, la chaleur et le vent restent utiles.
      this.get('https://air-quality-api.open-meteo.com/v1/air-quality', points, `hourly=dust&${range}`).catch(() => null),
    ]);
    return air.map(({ hourly: x }, p) => {
      const sand = new Map<number, number | null>((dust?.[p]?.hourly.time ?? []).map((t: number, i: number) => [t, dust![p].hourly.dust[i] ?? null]));
      return x.time.map((t: number, i: number) => ({
        at: new Date(t * 1000), temp: x.temperature_2m[i], humidity: x.relative_humidity_2m[i], wind: x.wind_speed_10m[i], gust: x.wind_gusts_10m[i],
        cloud: x.cloud_cover[i] ?? 0, day: x.is_day[i] === 1, dust: sand.get(t) ?? null,
      })).filter((r: Reading) => r.temp != null && r.humidity != null && r.gust != null);
    });
  }

  private async get(url: string, points: Point[], query: string, timeout = 20_000): Promise<any[]> {
    const at = `latitude=${points.map((p) => p.lat.toFixed(3)).join(',')}&longitude=${points.map((p) => p.lng.toFixed(3)).join(',')}`;
    const res = await fetch(`${url}?${at}&${query}&timezone=Africa/Tunis&timeformat=unixtime`, { signal: AbortSignal.timeout(timeout) });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) throw new Error(`Open-Meteo a répondu ${res.status}${body?.reason ? ` : ${body.reason}` : ''}`);
    const list = Array.isArray(body) ? body : [body];
    if (list.length !== points.length) throw new Error('Open-Meteo : réponse incomplète');
    return list;
  }
}
