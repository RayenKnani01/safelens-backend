import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Throttle } from './throttle.schema';

export const MAX_LOGIN_TRIES = 5;
export const LOCK_MINUTES = 15;

const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));

/** 429 avec un texte affichable et un code lisible par les applications. */
export function tooMany(message: string, code = 'too_many') {
  return new HttpException({ statusCode: HttpStatus.TOO_MANY_REQUESTS, message, code }, HttpStatus.TOO_MANY_REQUESTS);
}

/** Limite le nombre d'essais par clé. Les compteurs sont en base : ils survivent à un redémarrage. */
@Injectable()
export class ThrottleService {
  constructor(@InjectModel(Throttle.name) private readonly throttles: Model<Throttle>) {}

  static loginKey(email: string, deviceId?: string | null) {
    return `login:${email.trim().toLowerCase()}${deviceId ? `:${deviceId}` : ''}`;
  }

  /** Compte un essai AVANT de le vérifier : des requêtes simultanées ne dépassent pas la limite. */
  async hit(key: string, max: number, windowMinutes: number): Promise<{ allowed: boolean; retryInMinutes: number }> {
    const now = new Date();
    await this.throttles.deleteOne({ _id: key, resetAt: { $lte: now } }).exec();
    const resetAt = new Date(now.getTime() + windowMinutes * 60_000);
    const bump = () => this.throttles.findOneAndUpdate({ _id: key }, { $inc: { count: 1 }, $setOnInsert: { resetAt } }, { upsert: true, new: true }).exec();
    // Deux créations simultanées de la même clé : la seconde échoue une fois, puis incrémente.
    const doc = (await bump().catch((e) => (e?.code === 11000 ? bump() : Promise.reject(e))))!;
    if (doc.count <= max) return { allowed: true, retryInMinutes: 0 };
    // Le blocage dure une fenêtre entière à partir du premier essai en trop.
    if (doc.count === max + 1) await this.throttles.updateOne({ _id: key }, { $set: { resetAt } }).exec();
    return { allowed: false, retryInMinutes: minutes((doc.count === max + 1 ? resetAt : doc.resetAt).getTime() - now.getTime()) };
  }

  async clear(key: string): Promise<void> {
    await this.throttles.deleteOne({ _id: key }).exec();
  }

  /** Comptes bloqués en ce moment : e-mail → fin du blocage. */
  async lockedEmails(): Promise<Map<string, Date>> {
    const docs = await this.throttles.find({ count: { $gt: MAX_LOGIN_TRIES }, resetAt: { $gt: new Date() } }).exec();
    const out = new Map<string, Date>();
    for (const d of docs) {
      const m = /^login:([^:]+)$/.exec(d._id);
      if (m) out.set(m[1], d.resetAt);
    }
    return out;
  }
}
