import { createECDH, createPublicKey, randomBytes, verify } from 'crypto';
import { PushSender } from '../src/notifications/push-sender.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const ece = require('http_ece');
const b64 = (b: Buffer) => b.toString('base64url');

export interface Received { phone: FakePhone; title: string; body: string; lang: string; dir: string; navigate: string; ttl: number; urgency: string; topic?: string; claims: Record<string, any> }

/** Un téléphone et son abonnement : lui seul peut lire ce que le serveur chiffre. */
export class FakePhone {
  private readonly ecdh = createECDH('prime256v1');
  private readonly secret = randomBytes(16);
  readonly subscription: { endpoint: string; keys: { p256dh: string; auth: string } };

  constructor(host = 'web.push.apple.com') {
    this.ecdh.generateKeys();
    this.subscription = { endpoint: `https://${host}/${b64(randomBytes(32))}`, keys: { p256dh: b64(this.ecdh.getPublicKey()), auth: b64(this.secret) } };
  }

  read(body: Buffer) {
    return JSON.parse(ece.decrypt(body, { version: 'aes128gcm', privateKey: this.ecdh, authSecret: b64(this.secret) }).toString('utf8'));
  }
}

/** Tient le rôle d'Apple et de Google : vérifie la signature du serveur, puis remet le message au téléphone. */
export class FakePushService {
  readonly received: Received[] = [];
  status = 201;
  text = '';
  /** Coupures de réseau à venir, avant toute réponse. */
  cuts = 0;
  constructor(sender: PushSender, private readonly phones: FakePhone[]) {
    sender.post = async (endpoint, headers, body) => {
      if (this.cuts > 0) {
        this.cuts--;
        throw new TypeError('fetch failed');
      }
      const phone = this.phones.find((p) => p.subscription.endpoint === endpoint);
      if (!phone) throw new Error(`Adresse inconnue : ${endpoint}`);
      const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(String(headers.Authorization))!;
      const [h, c, sig] = token.split('.'), point = Buffer.from(key, 'base64url');
      const jwk = { kty: 'EC', crv: 'P-256', x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) };
      if (!verify('sha256', Buffer.from(`${h}.${c}`), { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))) return { status: 403, text: 'BadJwtToken' };
      const m = phone.read(body);
      if (m.web_push !== 8030) throw new Error('Message non déclaratif');
      const { title, body: text, lang, dir, navigate } = m.notification;
      this.received.push({ phone, title, body: text, lang, dir, navigate, ttl: Number(headers.TTL), urgency: String(headers.Urgency), topic: headers.Topic as string | undefined, claims: JSON.parse(Buffer.from(c, 'base64url').toString()) });
      return { status: this.status, text: this.text };
    };
  }

  /** Attend [n] messages, et vérifie qu'il n'en vient pas d'autre. */
  async until(n: number) {
    for (let i = 0; i < 400 && this.received.length < n; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30));
    expect(this.received).toHaveLength(n);
  }
}
