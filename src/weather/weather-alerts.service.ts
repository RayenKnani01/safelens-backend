import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuthUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { IncidentStatus, SEE_ALL_ROLES } from '../incidents/incident.enums';
import { Incident } from '../incidents/incident.schema';
import { IncidentsService } from '../incidents/incidents.service';
import { NotificationKind } from '../notifications/notification.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { PermitsService } from '../permits/permits.service';
import { SiteKind } from '../sites/site.schema';
import { SitesService, siteShortName } from '../sites/sites.service';
import { isUsable, UserDocument, userSiteIds } from '../users/user.schema';
import { UsersService } from '../users/users.service';
import { OpenMeteoClient } from './open-meteo.client';
import { adviceText, dayOf, Episode, Hazard, HAZARD_TITLE, hoursText, Level, tunisHour } from './weather.rules';
import { PastDay, WeatherHistory, WeatherNotice } from './weather.schema';
import { located, WeatherService } from './weather.service';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** On prévient avant que le travail devienne dangereux, pas quand il l'est déjà. */
export const LEAD_MS = 3 * HOUR;
/** La nuit, seul un danger réveille les équipes. */
const NIGHT = (h: number) => h >= 21 || h < 5;
const PERMIT_AHEAD_MS = 12 * HOUR;

interface Alert { siteId: string; siteName: string; e: Episode }
export interface HeatBand { from: number | null; to: number | null; days: number; incidents: number; per100Days: number | null }

/** Prévient les équipes d'un site avant la chaleur, le vent ou le sable, et les responsables des permis concernés. */
@Injectable()
export class WeatherAlertsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(WeatherAlertsService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @InjectModel(WeatherNotice.name) private readonly notices: Model<WeatherNotice>,
    @InjectModel(WeatherHistory.name) private readonly histories: Model<WeatherHistory>,
    @InjectModel(Incident.name) private readonly incidents: Model<Incident>,
    private readonly weather: WeatherService,
    private readonly client: OpenMeteoClient,
    private readonly sites: SitesService,
    private readonly users: UsersService,
    private readonly permits: PermitsService,
    private readonly reports: IncidentsService,
    private readonly notifications: NotificationsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test' || !this.weather.enabled) return;
    const tick = () => void this.tick().catch((e) => this.log.warn(`Alertes météo : ${(e as Error).message}`));
    setTimeout(tick, 5_000).unref();
    this.timer = setInterval(tick, 5 * MIN);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private historyFailedAt = 0;

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.sweep();
      await this.reports.fillWeather();
      // Deux ans d'historique, c'est une grosse demande : après un échec, on attend une heure.
      if (Date.now() - this.historyFailedAt > 60 * MIN) {
        await this.keepHistory().catch((e) => {
          this.historyFailedAt = Date.now();
          throw e;
        });
      }
    } finally {
      this.running = false;
    }
  }

  // ---------- alertes ----------

  /** Une alerte par site, par jour et par niveau ; une seule notification par personne, même pour plusieurs sites. */
  async sweep(now = new Date()): Promise<{ alerts: number; permits: number }> {
    await this.weather.refresh();
    if (!this.weather.fresh(now.getTime())) return { alerts: 0, permits: 0 };
    const test = this.weather.replay;
    const people = (await this.users.list()).filter(isUsable);
    const today = dayOf(now);
    const fresh: Alert[] = [];
    for (const s of (await this.sites.list()).filter((x) => x.kind !== SiteKind.Office)) {
      for (const e of this.weather.wholeDay(s.id, today)?.episodes ?? []) {
        if (e.level < 2) continue;
        // Un essai montre toute la journée, quelle que soit l'heure.
        if (!test && (e.to <= now || e.from.getTime() - LEAD_MS > now.getTime() || (NIGHT(tunisHour(now)) && e.level < 3))) continue;
        const a = { siteId: s.id, siteName: siteShortName(s.name), e };
        const count = people.filter((u) => concerned(u, s.id, e)).length;
        if (await this.once(`${s.id}:${today}:${e.hazard}:${e.level}`, a, null, count, test?.id)) fresh.push(a);
      }
    }
    for (const u of people) {
      const mine = fresh.filter((a) => concerned(u, a.siteId, a.e));
      if (mine.length) await this.tell(u, mine, !!test);
    }
    return { alerts: fresh.length, permits: await this.sweepPermits(now, test?.id) };
  }

  private async tell(u: UserDocument, alerts: Alert[], test: boolean) {
    const [a] = alerts;
    const kinds = [...new Set(alerts.map((x) => HAZARD_TITLE(x.e)))];
    const where = [...new Set(alerts.map((x) => x.siteName))];
    const one = alerts.length === 1;
    const title = one ? `${kinds[0]} · ${a.siteName}, ${hoursText(a.e.from, a.e.to)}` : where.length === 1 ? `${kinds.map((k, i) => (i ? k.toLowerCase() : k)).join(' et ')} · ${where[0]}` : `Alerte météo sur ${where.length} sites`;
    const body = one ? adviceText(a.e) : where.length === 1 ? alerts.map((x) => adviceText(x.e)).join(' ')
      : alerts.map((x) => `${x.siteName} : ${HAZARD_TITLE(x.e).toLowerCase()} ${hoursText(x.e.from, x.e.to)}`).join(' · ');
    await this.notifications.notify([u._id as Types.ObjectId], {
      kind: test ? NotificationKind.WeatherTest : NotificationKind.WeatherAlert, title: test ? `ESSAI · ${title}` : title, body, targetId: one || where.length === 1 ? a.siteId : null,
    });
  }

  /** Travaux des 12 prochaines heures que la météo doit arrêter : le responsable, le demandeur et le superviseur sont prévenus. */
  private async sweepPermits(now: Date, testId?: string): Promise<number> {
    let n = 0;
    for (const p of await this.permits.upcoming(now, new Date(now.getTime() + PERMIT_AHEAD_MS))) {
      const from = p.startAt > now ? p.startAt : now;
      for (const r of this.weather.risks(p.type, String(p.siteId), from, p.endAt)) {
        if (r.effect !== 'stop' && r.level < 3) continue;
        const a = { siteId: String(p.siteId), siteName: this.sites.name(String(p.siteId)) ?? '', e: r };
        if (!(await this.once(`permit:${p._id}:${+p.startAt}:${r.hazard}:${r.level}`, a, p._id as Types.ObjectId, 2, testId))) continue;
        n++;
        const title = `${r.effect === 'stop' ? 'À ne pas faire' : 'À reporter'} ${hoursText(r.from, r.to)} : ${p.title}`;
        const input = {
          kind: testId ? NotificationKind.WeatherTest : NotificationKind.WeatherPermit, title: testId ? `ESSAI · ${title}` : title,
          body: `${p.reference} · ${HAZARD_TITLE(r)}. ${adviceText(r)}`, targetId: p._id as Types.ObjectId,
        };
        const parties = [String(p.requesterId), String(p.holderId)];
        const bosses = (await this.users.list(Role.Supervisor)).filter((u) => isUsable(u) && userSiteIds(u).includes(String(p.siteId))).map((u) => String(u._id));
        await this.notifications.notify([...parties, ...bosses], input);
      }
    }
    return n;
  }

  /** Vrai la première fois seulement, même avec deux serveurs ou après un redémarrage. */
  private async once(key: string, a: Alert, permitId: Types.ObjectId | null, people: number, testId?: string): Promise<boolean> {
    const k = testId ? `essai:${testId}:${key}` : key;
    if (await this.notices.findOne({ key: k }).exec()) return false;
    try {
      await this.notices.create({
        key: k, siteId: new Types.ObjectId(a.siteId), permitId, day: dayOf(a.e.from), hazard: a.e.hazard, level: a.e.level, from: a.e.from, to: a.e.to,
        title: `${HAZARD_TITLE(a.e)}, ${hoursText(a.e.from, a.e.to)}`, body: adviceText(a.e), people, test: !!testId,
      });
      return true;
    } catch (e) {
      if ((e as { code?: number }).code === 11000) return false;
      throw e;
    }
  }

  /** Alertes envoyées aux sites, les plus récentes d'abord. */
  async history(limit = 60) {
    const docs = (await this.notices.find({ permitId: null }).sort({ createdAt: -1 }).limit(limit).exec()) as any[];
    return docs.map((d) => ({
      id: String(d._id), siteId: String(d.siteId), siteName: this.sites.name(String(d.siteId)), hazard: d.hazard as Hazard, level: d.level as Level,
      from: d.from, to: d.to, title: d.title, body: d.body, people: d.people, test: d.test, sentAt: d.createdAt,
    }));
  }

  // ---------- signalements et chaleur ----------

  /** Complète l'historique d'deux ans de chaque site : une demande au premier démarrage, puis un jour de plus par jour. */
  async keepHistory(now = new Date()): Promise<number> {
    const until = dayOf(new Date(now.getTime() - 2 * DAY));
    const start = dayOf(new Date(now.getTime() - 730 * DAY));
    const sites = (await this.sites.list()).filter(located);
    const known = new Map((await this.histories.find({}).exec()).map((h) => [String(h.siteId), [...h.days] as PastDay[]]));
    const last = (id: string) => known.get(id)?.at(-1)?.d ?? '';
    const missing = sites.filter((s) => last(s.id) < until);
    if (!missing.length) return 0;
    // Les sites en retard du même nombre de jours sont demandés ensemble.
    const groups = new Map<string, typeof missing>();
    for (const s of missing) groups.set(last(s.id), [...(groups.get(last(s.id)) ?? []), s]);
    for (const [from, group] of groups) {
      const first = from ? new Date(Date.parse(from) + DAY).toISOString().slice(0, 10) : start;
      // Quatre sites à la fois : une trop grosse demande est refusée, et ce qui est reçu reste acquis.
      for (let k = 0; k < group.length; k += 4) {
        const part = group.slice(k, k + 4);
        const lists = await this.client.pastDays(part, first, until);
        for (const [i, s] of part.entries()) {
          const days = [...(known.get(s.id) ?? []), ...lists[i].filter((d) => d.t !== null)].filter((d) => d.d >= start);
          await this.histories.findOneAndUpdate({ siteId: new Types.ObjectId(s.id) }, { $set: { days } }, { upsert: true }).exec();
        }
      }
    }
    return missing.length;
  }

  /**
   * Signalements pour 100 jours, selon la température maximale du jour sur le site. Le nombre seul tromperait :
   * il y a bien plus de jours à 25 °C que de jours à 42 °C.
   */
  async heatChart(user: AuthUser, months = 12, siteId?: string, now = new Date()): Promise<{ from: string; to: string; bands: HeatBand[]; unknown: number }> {
    const start = dayOf(new Date(now.getTime() - months * 30.44 * DAY));
    const all = (await this.histories.find(siteId ? { siteId: new Types.ObjectId(siteId) } : {}).exec()) as any[];
    const temps = new Map<string, Map<string, number>>();
    for (const h of all) temps.set(String(h.siteId), new Map((h.days as PastDay[]).filter((d) => d.d >= start && d.t !== null).map((d) => [d.d, d.t!])));
    const last = [...temps.values()].flatMap((m) => [...m.keys()]).sort().at(-1) ?? start;
    const filter: Record<string, unknown> = { status: { $ne: IncidentStatus.Draft }, siteId: siteId ? new Types.ObjectId(siteId) : { $ne: null }, occurredAt: { $gte: new Date(`${start}T00:00:00+01:00`) } };
    if (!SEE_ALL_ROLES.includes(user.role)) filter.reporterId = new Types.ObjectId(user.id);
    const docs = (await this.incidents.find(filter).exec()) as any[];
    // On ne compte que les sites où il y a eu au moins un signalement : les autres n'utilisent peut-être pas DerrickSafe.
    const used = new Set(docs.map((d) => String(d.siteId)));
    const edges = [null, 20, 30, 35, 40, null];
    const bands: HeatBand[] = edges.slice(0, -1).map((from, i) => ({ from, to: edges[i + 1], days: 0, incidents: 0, per100Days: null }));
    const bandOf = (t: number) => bands[t < 20 ? 0 : t < 30 ? 1 : t < 35 ? 2 : t < 40 ? 3 : 4];
    for (const [id, m] of temps) if (used.has(id)) for (const t of m.values()) bandOf(t).days++;
    let unknown = 0;
    for (const d of docs) {
      const t = temps.get(String(d.siteId))?.get(dayOf(new Date(d.occurredAt)));
      if (t === undefined) unknown++;
      else bandOf(t).incidents++;
    }
    for (const b of bands) b.per100Days = b.days ? Math.round((b.incidents / b.days) * 1000) / 10 : null;
    return { from: start, to: last, bands, unknown };
  }
}

/**
 * Équipe du site ; le responsable HSE suit tous les sites, comme un superviseur sans site affecté.
 * Un vent de niveau 2 n'arrête que le levage et la hauteur : il ne dérange que les responsables (et ceux qui ont un permis concerné).
 */
function concerned(u: UserDocument, siteId: string, e: Episode): boolean {
  if (u.role === Role.HseManager) return true;
  if (u.role !== Role.Supervisor && (u.role !== Role.Inspector || (e.hazard === 'wind' && e.level < 3))) return false;
  const own = userSiteIds(u);
  return own.includes(siteId) || (u.role === Role.Supervisor && !own.length);
}
