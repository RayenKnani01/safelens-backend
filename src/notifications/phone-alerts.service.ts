import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { UsersService } from '../users/users.service';
import { NotificationKind } from './notification.schema';
import { PushDevice, PushDeviceDocument } from './push.schema';
import { PushSender } from './push-sender.service';

export interface PhoneDevice { id: string; name: string; linkedAt: string; /** L'abonnement est fermé : relier à nouveau ce téléphone. */ gone: boolean }
export interface PhoneAlertState { available: boolean; enabled: boolean; /** Page à ajouter à l'écran d'accueil. */ page: string; key: string; devices: PhoneDevice[] }
export interface DeviceInput { endpoint: string; keys: { p256dh: string; auth: string }; name?: string }

/** Au-delà, le plus ancien laisse sa place. */
export const MAX_DEVICES = 5;

type Lang = 'fr' | 'ar' | 'en';
type Group = 'critical' | 'incident' | 'action' | 'inspection' | 'handover' | 'permit' | 'permitUrgent' | 'ppe' | 'account' | 'report' | 'emergency' | 'drill' | 'emergencyOver' | 'weather' | 'weatherPermit' | 'weatherTest' | 'test';

/**
 * Texte volontairement général : il s'affiche sur un écran verrouillé.
 * Ni nom, ni lieu, ni numéro : le détail se lit dans DerrickSafe.
 */
const TITLES: Record<Group, Record<Lang, string>> = {
  critical: { fr: 'Incident critique signalé', ar: 'تم الإبلاغ عن حادث خطير', en: 'Critical incident reported' },
  incident: { fr: 'Un signalement vous concerne', ar: 'بلاغ يخصك', en: 'A report needs you' },
  action: { fr: 'Une action vous concerne', ar: 'إجراء يخصك', en: 'An action needs you' },
  inspection: { fr: 'Une inspection vous concerne', ar: 'تفتيش يخصك', en: 'An inspection needs you' },
  handover: { fr: 'Nouvelle passation de poste', ar: 'تسليم مناوبة جديد', en: 'New shift handover' },
  permit: { fr: 'Un permis de travail vous concerne', ar: 'تصريح عمل يخصك', en: 'A work permit needs you' },
  permitUrgent: { fr: 'Permis de travail : action urgente', ar: 'تصريح عمل: إجراء عاجل', en: 'Work permit: urgent action' },
  ppe: { fr: 'Un EPI vous concerne', ar: 'معدات وقاية تخصك', en: 'Protective equipment needs you' },
  account: { fr: 'Une demande de compte attend', ar: 'طلب حساب في الانتظار', en: 'An account request is waiting' },
  report: { fr: 'Le bilan du mois est prêt', ar: 'التقرير الشهري جاهز', en: 'The monthly summary is ready' },
  emergency: { fr: 'URGENCE sur votre site', ar: 'حالة طوارئ في موقعك', en: 'EMERGENCY on your site' },
  drill: { fr: 'EXERCICE d’urgence sur votre site', ar: 'تمرين طوارئ في موقعك', en: 'Emergency DRILL on your site' },
  emergencyOver: { fr: 'L’alerte est terminée', ar: 'انتهت حالة الطوارئ', en: 'The alert is over' },
  weather: { fr: 'Alerte météo sur votre site', ar: 'تنبيه جوي في موقعك', en: 'Weather alert on your site' },
  weatherPermit: { fr: 'Météo dangereuse pendant votre permis', ar: 'طقس خطر أثناء تصريح عملك', en: 'Dangerous weather during your permit' },
  weatherTest: { fr: 'ESSAI : alerte météo', ar: 'تجربة: تنبيه جوي', en: 'TEST: weather alert' },
  test: { fr: 'DerrickSafe : les alertes marchent', ar: 'DerrickSafe: التنبيهات تعمل', en: 'DerrickSafe: alerts work' },
};
const ANSWER: Record<Lang, string> = {
  fr: 'Ouvrez DerrickSafe et dites si vous êtes en sécurité.', ar: 'افتح DerrickSafe وأخبرنا إن كنت في أمان.', en: 'Open DerrickSafe and say if you are safe.',
};
const OPEN: Record<Lang, string> = { fr: 'Ouvrez DerrickSafe pour voir le détail.', ar: 'افتح DerrickSafe لمعرفة التفاصيل.', en: 'Open DerrickSafe for the details.' };

const URGENT = new Set<NotificationKind>([NotificationKind.PermitSuspended, NotificationKind.PermitExpired, NotificationKind.PermitExpiring, NotificationKind.PpeUnsafe]);

function groupOf(kind: NotificationKind): Group {
  if (kind === NotificationKind.IncidentCritical) return 'critical';
  if (kind === NotificationKind.MonthlyReport) return 'report';
  if (kind === NotificationKind.AccountRequested) return 'account';
  if (kind === NotificationKind.EmergencyDrill) return 'drill';
  if (kind === NotificationKind.EmergencyEnded) return 'emergencyOver';
  if (kind.startsWith('emergency_')) return 'emergency';
  if (kind === NotificationKind.WeatherAlert) return 'weather';
  if (kind === NotificationKind.WeatherPermit) return 'weatherPermit';
  if (kind === NotificationKind.WeatherTest) return 'weatherTest';
  if (kind.startsWith('permit_')) return URGENT.has(kind) ? 'permitUrgent' : 'permit';
  const first = kind.split('_')[0];
  return first === 'incident' || first === 'action' || first === 'inspection' || first === 'handover' ? first : 'ppe';
}

/** Une réponse est attendue : en sécurité, ou besoin d'aide. */
const CALLS = new Set<Group>(['emergency', 'drill']);

/** L'application ouverte prévient elle-même : le téléphone n'a pas à sonner deux fois. */
const OPEN_FOR_MS = 45_000;

@Injectable()
export class PhoneAlertsService {
  private readonly log = new Logger(PhoneAlertsService.name);
  /** Dernière demande de l'application mobile, par utilisateur. En mémoire : perdue au redémarrage, sans conséquence. */
  private readonly open = new Map<string, number>();

  constructor(
    @InjectModel(PushDevice.name) private readonly devices: Model<PushDevice>,
    private readonly users: UsersService,
    private readonly push: PushSender,
  ) {}

  seen(userId: string) {
    this.open.set(userId, Date.now());
  }

  /** L'application passe en arrière-plan : les alertes suivantes partent vers le téléphone. */
  away(userId: string) {
    this.open.delete(userId);
  }

  async state(userId: string): Promise<PhoneAlertState> {
    if (!this.push.page) return { available: false, enabled: false, page: '', key: '', devices: [] };
    const devices = (await this.find(userId)).map((d) => ({ id: String(d._id), name: d.name, linkedAt: (d.createdAt ?? new Date()).toISOString(), gone: !!d.goneAt }));
    return { available: true, enabled: devices.some((d) => !d.gone), page: this.push.page, key: await this.push.publicKey(), devices };
  }

  /** Relie un téléphone au compte. Le même téléphone passe d'un compte à l'autre : il ne sonne que pour le dernier. */
  async link(userId: string, dto: DeviceInput): Promise<PhoneAlertState & { device: string }> {
    if (!this.push.page) throw new ServiceUnavailableException('Les alertes sur le téléphone ne sont pas activées sur ce serveur');
    const owner = new Types.ObjectId(userId);
    const move = async () => {
      const d = await this.devices.findOne({ endpoint: dto.endpoint }).exec();
      if (!d) return null;
      d.userId = owner;
      if (dto.name) d.name = dto.name;
      return d.save();
    };
    let doc = await move();
    if (!doc) {
      try {
        doc = await this.devices.create({ userId: owner, endpoint: dto.endpoint, p256dh: dto.keys.p256dh, auth: dto.keys.auth, name: dto.name ?? '', goneAt: null });
      } catch (e) {
        doc = await move(); // envoyé deux fois en même temps
        if (!doc) throw e;
      }
      // Relié à nouveau : l'ancien abonnement, fermé, disparaît de la liste.
      await this.devices.deleteMany({ userId: owner, goneAt: { $ne: null } }).exec();
    }
    const id = String(doc._id);
    for (const old of (await this.find(userId)).filter((d) => String(d._id) !== id).slice(MAX_DEVICES - 1)) await this.devices.deleteOne({ _id: old._id }).exec();
    return { ...(await this.state(userId)), device: id };
  }

  async unlink(userId: string, id: string): Promise<PhoneAlertState> {
    const doc = isValidObjectId(id) ? await this.devices.findOne({ _id: new Types.ObjectId(id), userId: new Types.ObjectId(userId) }).exec() : null;
    if (!doc) throw new NotFoundException('Téléphone introuvable');
    await this.devices.deleteOne({ _id: doc._id }).exec();
    return this.state(userId);
  }

  async test(userId: string): Promise<{ sent: boolean }> {
    if (!this.push.page) return { sent: false };
    return { sent: await this.ring(userId, 'test') };
  }

  /** Prévient les téléphones dont l'application est fermée. Ne fait jamais échouer l'appelant. */
  async send(userIds: string[], kind: NotificationKind): Promise<void> {
    if (!this.push.page) return;
    const group = groupOf(kind);
    // Une urgence sonne toujours : le téléphone peut être posé, DerrickSafe ouvert.
    const closed = CALLS.has(group) ? userIds : userIds.filter((id) => Date.now() - (this.open.get(id) ?? 0) > OPEN_FOR_MS);
    await Promise.all(closed.map((id) => this.ring(id, group).catch((e) => this.log.warn(`Alerte non envoyée : ${(e as Error).message}`))));
  }

  /** Parmi ces personnes, celles dont le téléphone sonne même DerrickSafe fermé. */
  async enabledAmong(userIds: string[]): Promise<Set<string>> {
    if (!this.push.page || !userIds.length) return new Set();
    const docs = await this.devices.find({ userId: { $in: userIds.map((id) => new Types.ObjectId(id)) }, goneAt: null }).exec();
    return new Set(docs.map((d) => String(d.userId)));
  }

  /** Compte supprimé : ses téléphones ne sonnent plus. */
  async forget(userId: string): Promise<void> {
    this.open.delete(userId);
    await this.devices.deleteMany({ userId: new Types.ObjectId(userId) }).exec();
  }

  /** Le plus récent d'abord. */
  private async find(userId: string): Promise<PushDeviceDocument[]> {
    return this.devices.find({ userId: new Types.ObjectId(userId) }).sort({ createdAt: -1 }).exec();
  }

  private async langOf(userId: string): Promise<Lang> {
    const l = (await this.users.findById(userId))?.language;
    return l === 'ar' || l === 'en' ? l : 'fr';
  }

  /** Tous les téléphones de la personne. Vrai si l'un d'eux au moins a été prévenu. */
  private async ring(userId: string, group: Group): Promise<boolean> {
    const devices = (await this.find(userId)).filter((d) => !d.goneAt);
    if (!devices.length) return false;
    const lang = await this.langOf(userId);
    const call = CALLS.has(group);
    const message = {
      title: TITLES[group][lang], body: call ? ANSWER[lang] : OPEN[lang], lang,
      navigate: `${this.push.page}#o=${call ? group : 'alerts'}&d=${Math.floor(Date.now() / 1000)}`,
      urgent: call || group === 'critical' || group === 'permitUrgent',
      ttl: call ? 15 * 60 : 24 * 3600,
      // Les rappels d'une urgence et sa fin se remplacent : le téléphone rallumé ne dit que la dernière chose vraie.
      ...(call || group === 'emergencyOver' ? { topic: 'urgence' } : {}),
    };
    const results = await Promise.all(devices.map(async (d) => {
      const r = await this.push.send(d, message);
      if (r === 'gone') {
        d.goneAt = new Date();
        await d.save();
      }
      return r;
    }));
    return results.includes('sent');
  }
}
