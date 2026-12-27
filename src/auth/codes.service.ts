import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { ThrottleService, tooMany } from '../security/throttle.service';
import { AuthCode, AuthCodeDocument, CodeKind } from './auth-code.schema';
import { hmac, randomCode, safeEqual } from './crypto';

export const CODE_MINUTES = 10;
export const INVITE_DAYS = 7;
export const MAX_TRIES = 5;
const MAX_SENDS = 5;
const RESEND_SECONDS = 30;

export const badCode = () => new BadRequestException({ statusCode: 400, code: 'bad_code', message: 'Code incorrect ou expiré' });

/** Codes à 6 chiffres : 5 essais, 10 minutes, usage unique. */
@Injectable()
export class CodesService {
  constructor(
    @InjectModel(AuthCode.name) private readonly codes: Model<AuthCode>,
    private readonly throttle: ThrottleService,
    private readonly config: ConfigService,
  ) {}

  private hash(id: unknown, code: string) {
    return hmac(this.config.getOrThrow<string>('jwtSecret'), `${String(id)}:${code}`);
  }

  /** Crée un code. `decoy` : même réponse pour une adresse inconnue, sans code valable. */
  async create(kind: CodeKind, email: string, opts: { userId?: Types.ObjectId | null; data?: Record<string, any>; decoy?: boolean; minutes?: number; noCode?: boolean } = {}) {
    const limit = await this.throttle.hit(`send:${kind}:${email}`, 5, 60);
    if (!limit.allowed) throw tooMany(`Trop de codes demandés. Réessayez dans ${limit.retryInMinutes} min.`);
    const _id = new Types.ObjectId();
    const code = randomCode();
    const now = new Date();
    const doc = await this.codes.create({
      _id, kind, email, userId: opts.userId ?? null, codeHash: opts.decoy || opts.noCode ? '' : this.hash(_id, code),
      attempts: 0, sends: 1, sentAt: now, expiresAt: new Date(now.getTime() + (opts.minutes ?? CODE_MINUTES) * 60_000), usedAt: null, data: opts.data ?? {},
    } as any);
    return { doc: doc as AuthCodeDocument, code };
  }

  /** Nouveau code pour la même demande ; l'ancien ne marche plus. */
  async renew(id: string, kinds: CodeKind[]): Promise<{ doc: AuthCodeDocument; code: string }> {
    const doc = isValidObjectId(id) ? ((await this.codes.findById(id).exec()) as AuthCodeDocument | null) : null;
    const now = new Date();
    if (!doc || !kinds.includes(doc.kind) || doc.usedAt || doc.expiresAt <= now) throw badCode();
    const wait = RESEND_SECONDS - Math.floor((now.getTime() - doc.sentAt.getTime()) / 1000);
    if (wait > 0) throw tooMany(`Attendez ${wait} s avant de demander un autre code.`);
    if (doc.sends >= MAX_SENDS) throw tooMany('Trop de codes demandés. Recommencez plus tard.');
    const code = randomCode();
    const decoy = !doc.codeHash;
    await this.codes.updateOne({ _id: doc._id }, {
      $set: { codeHash: decoy ? '' : this.hash(doc._id, code), attempts: 0, sends: doc.sends + 1, sentAt: now, expiresAt: new Date(now.getTime() + CODE_MINUTES * 60_000) },
    }).exec();
    return { doc, code };
  }

  /** Compte l'essai puis rend la demande ; lève « code incorrect » si elle n'existe plus ou a trop d'essais. */
  private async attempt(filter: Record<string, unknown>): Promise<AuthCodeDocument> {
    const doc = await this.codes.findOneAndUpdate(
      { ...filter, usedAt: null, expiresAt: { $gt: new Date() }, attempts: { $lt: MAX_TRIES } }, { $inc: { attempts: 1 } }, { new: true },
    ).exec();
    if (!doc) throw badCode();
    return doc as AuthCodeDocument;
  }

  /** Vérifie un code envoyé par e-mail et le brûle. */
  async check(id: string, kind: CodeKind, code: string): Promise<AuthCodeDocument> {
    if (!isValidObjectId(id)) throw badCode();
    const doc = await this.attempt({ _id: new Types.ObjectId(id), kind });
    return this.finish(doc, !!doc.codeHash && safeEqual(doc.codeHash, this.hash(doc._id, code)));
  }

  /** Même chose avec une vérification fournie par l'appelant (application d'authentification). */
  async checkWith(id: string, kind: CodeKind, verify: (doc: AuthCodeDocument) => Promise<boolean>): Promise<AuthCodeDocument> {
    if (!isValidObjectId(id)) throw badCode();
    const doc = await this.attempt({ _id: new Types.ObjectId(id), kind });
    return this.finish(doc, await verify(doc));
  }

  matches(doc: AuthCodeDocument, code: string) {
    return !!doc.codeHash && safeEqual(doc.codeHash, this.hash(doc._id, code));
  }

  /** L'invitation se retrouve par l'adresse : la personne tape son e-mail et le code reçu. */
  async checkInvite(email: string, code: string): Promise<AuthCodeDocument> {
    const doc = await this.attempt({ email, kind: 'invite' });
    return this.finish(doc, this.matches(doc, code));
  }

  private async finish(doc: AuthCodeDocument, ok: boolean): Promise<AuthCodeDocument> {
    if (!ok) throw badCode();
    // Brûlé une seule fois, même si deux requêtes arrivent ensemble.
    const burnt = await this.codes.findOneAndUpdate({ _id: doc._id, usedAt: null }, { $set: { usedAt: new Date() } }, { new: true }).exec();
    if (!burnt) throw badCode();
    return doc;
  }

  /** Annule les demandes en cours d'une personne (nouveau mot de passe, invitation remplacée…). */
  async cancel(filter: { userId?: Types.ObjectId; email?: string; kind?: CodeKind }) {
    await this.codes.deleteMany(filter).exec();
  }
}
