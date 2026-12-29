import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { randomBytes } from 'crypto';
import { Model, Types } from 'mongoose';
import { UsersService } from '../users/users.service';
import { NotificationKind } from './notification.schema';
import { PhoneAlert } from './phone-alert.schema';

export interface PhoneAlertState { available: boolean; enabled: boolean; topic: string | null; server: string }

type Lang = 'fr' | 'ar' | 'en';
type Group = 'critical' | 'incident' | 'action' | 'inspection' | 'handover' | 'permit' | 'permitUrgent' | 'ppe' | 'account' | 'report' | 'emergency' | 'drill' | 'emergencyOver' | 'weather' | 'weatherPermit' | 'weatherTest' | 'test';

/**
 * Texte volontairement général : il passe par un service extérieur et s'affiche sur un écran verrouillé.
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

/** L'application ouverte prévient elle-même : le téléphone n'a pas à sonner deux fois. */
const OPEN_FOR_MS = 45_000;

@Injectable()
export class PhoneAlertsService {
  private readonly log = new Logger(PhoneAlertsService.name);
  /** Dernière demande de l'application mobile, par utilisateur. En mémoire : perdue au redémarrage, sans conséquence. */
  private readonly open = new Map<string, number>();
  private readonly server: string;

  constructor(
    @InjectModel(PhoneAlert.name) private readonly alerts: Model<PhoneAlert>,
    private readonly users: UsersService,
    config: ConfigService,
  ) {
    this.server = config.get<string>('ntfyUrl') ?? '';
  }

  seen(userId: string) {
    this.open.set(userId, Date.now());
  }

  /** L'application passe en arrière-plan : les alertes suivantes partent vers le téléphone. */
  away(userId: string) {
    this.open.delete(userId);
  }

  async state(userId: string): Promise<PhoneAlertState> {
    const doc = await this.find(userId);
    return { available: !!this.server, enabled: !!this.server && !!doc?.enabled, topic: doc?.enabled ? doc.topic : null, server: this.server };
  }

  async setEnabled(userId: string, enabled: boolean): Promise<PhoneAlertState> {
    if (enabled && !this.server) throw new ServiceUnavailableException('Les alertes sur le téléphone ne sont pas activées sur ce serveur');
    const doc = await this.find(userId);
    if (!doc) {
      if (enabled) await this.alerts.create({ userId: new Types.ObjectId(userId), topic: newTopic(), enabled: true });
    } else if (doc.enabled !== enabled) {
      doc.enabled = enabled;
      // Réactiver donne un nouveau canal : l'ancien nom, peut-être partagé, ne reçoit plus rien.
      if (enabled) doc.topic = newTopic();
      await doc.save();
    }
    return this.state(userId);
  }

  async test(userId: string): Promise<{ sent: boolean }> {
    const doc = await this.find(userId);
    if (!doc?.enabled || !this.server) return { sent: false };
    return { sent: await this.publish(doc.topic, await this.langOf(userId), 'test', false) };
  }

  /** Prévient les téléphones dont l'application est fermée. Ne fait jamais échouer l'appelant. */
  async send(userIds: string[], kind: NotificationKind): Promise<void> {
    if (!this.server) return;
    const group = groupOf(kind);
    const emergency = group === 'emergency' || group === 'drill';
    // Une urgence sonne toujours : le téléphone peut être posé, DerrickSafe ouvert.
    const closed = emergency ? userIds : userIds.filter((id) => Date.now() - (this.open.get(id) ?? 0) > OPEN_FOR_MS);
    await Promise.all(
      closed.map(async (id) => {
        try {
          const doc = await this.find(id);
          if (!doc?.enabled) return;
          await this.publish(doc.topic, await this.langOf(id), group, emergency || group === 'critical' || group === 'permitUrgent');
        } catch (e) {
          this.log.warn(`Alerte non envoyée : ${(e as Error).message}`);
        }
      }),
    );
  }

  /** Parmi ces personnes, celles dont le téléphone sonne même DerrickSafe fermé. */
  async enabledAmong(userIds: string[]): Promise<Set<string>> {
    if (!this.server || !userIds.length) return new Set();
    const docs = await this.alerts.find({ userId: { $in: userIds.map((id) => new Types.ObjectId(id)) }, enabled: true }).exec();
    return new Set(docs.map((d) => String(d.userId)));
  }

  /** Compte supprimé : le canal ne sert plus. */
  async forget(userId: string): Promise<void> {
    this.open.delete(userId);
    await this.alerts.deleteMany({ userId: new Types.ObjectId(userId) }).exec();
  }

  private find(userId: string) {
    return this.alerts.findOne({ userId: new Types.ObjectId(userId) }).exec();
  }

  private async langOf(userId: string): Promise<Lang> {
    const l = (await this.users.findById(userId))?.language;
    return l === 'ar' || l === 'en' ? l : 'fr';
  }

  private async publish(topic: string, lang: Lang, group: Group, urgent: boolean): Promise<boolean> {
    try {
      const res = await fetch(this.server, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic, title: TITLES[group][lang], message: group === 'emergency' || group === 'drill' ? ANSWER[lang] : OPEN[lang], priority: urgent ? 5 : 4,
          click: group === 'emergency' || group === 'drill' ? 'safelens://emergency' : 'safelens://alerts',
          ...(group === 'emergency' ? { tags: ['rotating_light'] } : {}),
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) this.log.warn(`ntfy a répondu ${res.status}`);
      return res.ok;
    } catch (e) {
      this.log.warn(`ntfy injoignable : ${(e as Error).message}`);
      return false;
    }
  }
}

/** 128 bits de hasard : impossible à deviner. */
const newTopic = () => `safelens-${randomBytes(16).toString('hex')}`;
