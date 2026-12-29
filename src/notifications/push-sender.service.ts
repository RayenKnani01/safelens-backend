import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import { PushKeys } from './push.schema';

export interface PushTarget { endpoint: string; p256dh: string; auth: string }
export interface PushMessage {
  title: string;
  body: string;
  lang: string;
  /** Page ouverte quand l'alerte est touchée. */
  navigate: string;
  urgent: boolean;
  /** Au-delà (secondes), un téléphone éteint ne reçoit plus l'alerte : elle ne serait plus vraie. */
  ttl: number;
  /** Un téléphone éteint ne reçoit que la dernière alerte de ce nom (32 caractères au plus). */
  topic?: string;
}
/** gone : cet abonnement n'existe plus. */
export type PushResult = 'sent' | 'gone' | 'failed';

/** Seuls services connus des navigateurs : le serveur n'écrit à aucune autre adresse, même si on la lui donne. */
const SERVICES = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];

export function isPushEndpoint(text: string): boolean {
  try {
    const u = new URL(text);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && SERVICES.some((s) => s.test(u.hostname));
  } catch {
    return false;
  }
}

const RETRY_AFTER_MS = [300, 1500];

/** Envoi « Web Push » : gratuit, sans compte de développeur, chiffré pour le seul téléphone visé. */
@Injectable()
export class PushSender {
  private readonly log = new Logger(PushSender.name);
  private keys: Promise<{ publicKey: string; privateKey: string }> | null = null;
  /** Page « Alertes », ajoutée à l'écran d'accueil de l'iPhone. Vide : alertes coupées. */
  readonly page: string;

  constructor(@InjectModel(PushKeys.name) private readonly store: Model<PushKeys>, config: ConfigService) {
    this.page = config.get<string>('alertsPage') ?? '';
  }

  async publicKey(): Promise<string> {
    return (await this.load()).publicKey;
  }

  async send(to: PushTarget, m: PushMessage): Promise<PushResult> {
    try {
      const { publicKey, privateKey } = await this.load();
      // « web_push: 8030 » : iOS 18.4 et suivants affichent l'alerte eux-mêmes, sans exécuter la page. Les autres passent par son service worker.
      const payload = JSON.stringify({
        web_push: 8030,
        notification: { title: m.title, body: m.body, lang: m.lang, dir: m.lang === 'ar' ? 'rtl' : 'ltr', navigate: m.navigate, silent: false, ...(m.urgent ? { requireInteraction: true } : {}) },
      });
      const r = generateRequestDetails({ endpoint: to.endpoint, keys: { p256dh: to.p256dh, auth: to.auth } }, payload, {
        vapidDetails: { subject: this.page, publicKey, privateKey }, TTL: m.ttl, urgency: m.urgent ? 'high' : 'normal', topic: m.topic, contentEncoding: 'aes128gcm',
      });
      const res = await this.insist(r.endpoint, r.headers as Record<string, string | number>, r.body as Buffer);
      if (res.status >= 200 && res.status < 300) return 'sent';
      // 404, 410 : abonnement fermé. 403 VapidPkHashMismatch : abonnement fait pour les clés d'un autre serveur.
      if (res.status === 404 || res.status === 410 || /VapidPkHashMismatch/.test(res.text)) return 'gone';
      this.log.warn(`${new URL(to.endpoint).hostname} a répondu ${res.status} ${res.text.slice(0, 120)}`);
      return 'failed';
    } catch (e) {
      this.log.warn(`Alerte non envoyée : ${(e as Error).message}`);
      return 'failed';
    }
  }

  /** Une connexion coupée ou un service débordé ne doit pas faire manquer une évacuation : trois essais en quelques secondes. */
  private async insist(endpoint: string, headers: Record<string, string | number>, body: Buffer) {
    for (let n = 0; ; n++) {
      const last = n === RETRY_AFTER_MS.length;
      try {
        const res = await this.post(endpoint, headers, body);
        if (last || (res.status !== 429 && res.status < 500)) return res;
      } catch (e) {
        if (last) throw e;
      }
      await new Promise((r) => setTimeout(r, RETRY_AFTER_MS[n]));
    }
  }

  /** Séparé pour les tests : tout le reste, chiffrement compris, y est réel. */
  async post(endpoint: string, headers: Record<string, string | number>, body: Buffer): Promise<{ status: number; text: string }> {
    const { 'Content-Length': _, ...rest } = headers; // calculé par fetch
    const res = await fetch(endpoint, {
      method: 'POST', headers: rest as Record<string, string>, body: new Uint8Array(body), redirect: 'error', signal: AbortSignal.timeout(6000),
    });
    return { status: res.status, text: await res.text().catch(() => '') };
  }

  private load() {
    this.keys ??= this.read().catch((e) => {
      this.keys = null; // base momentanément absente : on réessaiera
      throw e;
    });
    return this.keys;
  }

  /** Changer de clés couperait tous les téléphones : elles restent dans la base, avec les abonnements. */
  private async read() {
    const find = () => this.store.findOne({ _id: 'vapid' }).exec();
    let doc = await find();
    if (!doc) {
      try {
        doc = await this.store.create({ _id: 'vapid', ...generateVAPIDKeys() });
      } catch (e) {
        doc = await find(); // deux serveurs démarrés en même temps : le premier a gagné
        if (!doc) throw e;
      }
    }
    return { publicKey: doc.publicKey, privateKey: doc.privateKey };
  }
}
