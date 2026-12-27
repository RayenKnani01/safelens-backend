import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { UserDocument } from '../users/user.schema';
import { randomToken, safeEqual, sha256 } from './crypto';
import { Session, SessionDocument, TrustedDevice, TrustedDeviceDocument } from './session.schema';

const TRUST_DAYS = 90;
const SEEN_EVERY_MS = 5 * 60_000;

/** Ce qu'on sait de l'appareil qui se connecte. */
export interface ClientInfo {
  ip: string;
  userAgent: string;
  deviceName?: string;
  platform?: string;
}

/** « Chrome · Windows » à partir de l'en-tête du navigateur. */
export function browserName(ua: string): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return [browser, os].filter(Boolean).join(' · ') || 'Appareil inconnu';
}

@Injectable()
export class SessionsService {
  constructor(
    @InjectModel(Session.name) private readonly sessions: Model<Session>,
    @InjectModel(TrustedDevice.name) private readonly devices: Model<TrustedDevice>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  private nameOf(c: ClientInfo) {
    return (c.deviceName ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || browserName(c.userAgent);
  }

  async open(user: UserDocument, client: ClientInfo, deviceId: Types.ObjectId | null) {
    const minutes = this.config.get<number>('jwtExpiresMinutes', 720);
    const now = new Date();
    const s = await this.sessions.create({
      userId: user._id, deviceId, deviceName: this.nameOf(client), platform: client.platform === 'mobile' ? 'mobile' : 'web', ip: client.ip,
      lastSeenAt: now, expiresAt: new Date(now.getTime() + minutes * 60_000),
    } as any);
    const accessToken = await this.jwt.signAsync({ sub: String(user._id), role: user.role, sid: String(s._id) });
    return { accessToken, tokenType: 'bearer', expiresIn: minutes * 60 };
  }

  /** Session du jeton si elle n'a pas été fermée. */
  async find(sid: unknown, userId: string): Promise<SessionDocument | null> {
    if (typeof sid !== 'string' || !isValidObjectId(sid)) return null;
    const s = (await this.sessions.findById(sid).exec()) as SessionDocument | null;
    if (!s || String(s.userId) !== userId || s.expiresAt <= new Date()) return null;
    if (Date.now() - s.lastSeenAt.getTime() > SEEN_EVERY_MS) {
      void this.sessions.updateOne({ _id: s._id }, { $set: { lastSeenAt: new Date() } }).exec().catch(() => undefined);
    }
    return s;
  }

  async list(userId: string, currentSid: string) {
    const docs = await this.sessions.find({ userId: new Types.ObjectId(userId), expiresAt: { $gt: new Date() } }).sort({ lastSeenAt: -1 }).exec();
    return docs.map((s: any) => ({
      id: String(s._id), deviceName: s.deviceName, platform: s.platform, ip: s.ip, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt,
      current: String(s._id) === currentSid,
    }));
  }

  /** Ferme une session et oublie l'appareil : il redemandera un code. */
  async close(userId: string, sid: string, forget = true): Promise<boolean> {
    const s = isValidObjectId(sid) ? await this.sessions.findById(sid).exec() : null;
    if (!s || String(s.userId) !== userId) return false;
    if (forget && s.deviceId) await this.devices.deleteOne({ _id: s.deviceId }).exec();
    await this.sessions.deleteOne({ _id: s._id }).exec();
    return true;
  }

  /** Ferme toutes les sessions, sauf éventuellement celle en cours. */
  async closeAll(userId: string | Types.ObjectId, exceptSid?: string): Promise<void> {
    const uid = new Types.ObjectId(String(userId));
    const keep = exceptSid && isValidObjectId(exceptSid) ? await this.sessions.findById(exceptSid).exec() : null;
    await this.sessions.deleteMany(keep ? { userId: uid, _id: { $ne: keep._id } } : { userId: uid }).exec();
    await this.devices.deleteMany(keep?.deviceId ? { userId: uid, _id: { $ne: keep.deviceId } } : { userId: uid }).exec();
  }

  /** Jeton de confiance remis à l'appareil : « identifiant.secret », seule l'empreinte est gardée. */
  async trust(user: UserDocument, client: ClientInfo): Promise<{ id: Types.ObjectId; token: string }> {
    const secret = randomToken();
    const d = await this.devices.create({
      userId: user._id, tokenHash: sha256(secret), name: this.nameOf(client), expiresAt: new Date(Date.now() + TRUST_DAYS * 86_400_000),
    } as any);
    return { id: d._id as Types.ObjectId, token: `${String(d._id)}.${secret}` };
  }

  async trusted(userId: Types.ObjectId, token?: string): Promise<TrustedDeviceDocument | null> {
    const [id, secret] = (token ?? '').split('.');
    if (!secret || !isValidObjectId(id)) return null;
    const d = (await this.devices.findById(id).exec()) as TrustedDeviceDocument | null;
    if (!d || String(d.userId) !== String(userId) || d.expiresAt <= new Date() || !safeEqual(d.tokenHash, sha256(secret))) return null;
    return d;
  }
}
