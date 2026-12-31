import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import * as QRCode from 'qrcode';
import { Role } from '../common/role.enum';
import { MailService } from '../mail/mail.service';
import { templates } from '../mail/mail.templates';
import { NotificationKind } from '../notifications/notification.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { LOCK_MINUTES, MAX_LOGIN_TRIES, ThrottleService, tooMany } from '../security/throttle.service';
import { SettingsService } from '../settings/settings.service';
import { AccountStatus, isUsable, toUserResponse, UserDocument } from '../users/user.schema';
import { UsersService } from '../users/users.service';
import { badCode, CODE_MINUTES, CodesService } from './codes.service';
import { randomToken, recoveryCodes, safeEqual, seal, sha256, unseal } from './crypto';
import { AcceptInviteDto, LoginDto, RegisterDto, ResetDto, UpdateMeDto, VerifyLoginDto } from './dto/auth.dto';
import { ClientInfo, SessionsService } from './sessions.service';
import { matchTotp, newSecret, otpauthUrl } from './totp';

const denied = (code: string, message: string) => new ForbiddenException({ statusCode: 403, code, message });

/** « ra•••@gmail.com » : assez pour reconnaître son adresse, pas pour la lire. */
export const maskEmail = (email: string) => {
  const [name, domain] = email.split('@');
  return `${name.slice(0, name.length > 3 ? 2 : 1)}•••@${domain}`;
};

/** Empreinte de comparaison quand le compte n'existe pas : la réponse prend le même temps. */
const DUMMY_HASH = UsersService.hash(randomToken());

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersService,
    private readonly codes: CodesService,
    private readonly sessions: SessionsService,
    private readonly throttle: ThrottleService,
    private readonly mail: MailService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  private web(path: string) {
    return `${this.config.get<string>('webUrl', 'http://localhost:5173')}${path}`;
  }

  /** Limite les demandes venant d'une même adresse IP ; large, car tout un site peut partager la même. */
  private async limitIp(ip: string) {
    const r = await this.throttle.hit(`ip:${ip}`, 100, 15);
    if (!r.allowed) throw tooMany(`Trop de demandes depuis ce réseau. Réessayez dans ${r.retryInMinutes} min.`);
  }

  /** Ce que les écrans publics peuvent proposer. */
  async options() {
    const s = await this.settings.get();
    return { signup: s.signupEnabled && this.mail.mode !== 'off', reset: this.mail.mode !== 'off', domains: s.allowedEmailDomains };
  }

  // ---------- Connexion ----------

  private assertUsable(user: UserDocument) {
    const status = user.status ?? AccountStatus.Active;
    if (status === AccountStatus.Pending) throw denied('pending', 'Votre demande attend la validation d’un administrateur.');
    if (status === AccountStatus.Rejected) throw denied('rejected', 'Votre demande de compte a été refusée.');
    if (!isUsable(user)) throw denied('disabled', 'Compte désactivé');
  }

  async login(dto: LoginDto, client: ClientInfo) {
    const user = await this.users.findByEmail(dto.email);
    // Un appareil déjà vérifié a son propre compteur : un inconnu ne peut pas bloquer le vrai titulaire.
    const device = user ? await this.sessions.trusted(user._id, dto.deviceToken) : null;
    const key = ThrottleService.loginKey(dto.email, device ? String(device._id) : null);
    const limit = await this.throttle.hit(key, MAX_LOGIN_TRIES, LOCK_MINUTES);
    if (!limit.allowed) {
      throw tooMany(`Connexion bloquée après ${MAX_LOGIN_TRIES} essais. Réessayez dans ${limit.retryInMinutes} min ou choisissez un nouveau mot de passe.`, 'locked');
    }
    const ok = await UsersService.verify(dto.password, user?.passwordHash ?? (await DUMMY_HASH));
    // Un invité n'a pas encore de mot de passe : même réponse qu'un mauvais mot de passe.
    if (!user || !ok || user.status === AccountStatus.Invited) throw new UnauthorizedException('Email ou mot de passe incorrect');
    await this.throttle.clear(key);
    this.assertUsable(user);

    if (device) return this.finishLogin(user, client, device._id as Types.ObjectId);
    if (user.totpEnabledAt) {
      const { doc } = await this.codes.create('login', user.email, { userId: user._id, data: { method: 'totp' }, noCode: true });
      return { otpRequired: true as const, challengeId: String(doc._id), method: 'totp' as const, emailHint: null, expiresIn: CODE_MINUTES * 60 };
    }
    if (this.mail.canDeliver(user.email)) {
      const { doc, code } = await this.codes.create('login', user.email, { userId: user._id, data: { method: 'email' } });
      await this.mail.send(user.email, templates.code(user.language, 'login', code, CODE_MINUTES));
      return { otpRequired: true as const, challengeId: String(doc._id), method: 'email' as const, emailHint: maskEmail(user.email), expiresIn: CODE_MINUTES * 60 };
    }
    // Compte de démonstration, ou envoi d'e-mails non configuré : aucun code possible.
    return this.finishLogin(user, client, null);
  }

  private async finishLogin(user: UserDocument, client: ClientInfo, deviceId: Types.ObjectId | null) {
    await this.users.patch(user._id, { lastLoginAt: new Date() });
    return this.sessions.open(user, client, deviceId);
  }

  async verifyLogin(dto: VerifyLoginDto, client: ClientInfo) {
    let user: UserDocument | null = null;
    const doc = await this.codes.checkWith(dto.challengeId, 'login', async (ch) => {
      user = ch.userId ? await this.users.findById(String(ch.userId)) : null;
      if (!user) return false;
      await this.limitCodes(user);
      return ch.data?.method === 'totp' ? this.useTotp(user, dto.code) : this.codes.matches(ch, dto.code);
    });
    const u = user as UserDocument | null;
    if (!u) throw badCode();
    this.assertUsable(u);
    await this.throttle.clear(`otp:${String(u._id)}`);
    if (doc.data?.method === 'email' && !u.emailVerifiedAt) await this.users.patch(u._id, { emailVerifiedAt: new Date() });
    const trust = await this.sessions.trust(u, client);
    return { ...(await this.finishLogin(u, client, trust.id)), deviceToken: trust.token };
  }

  /** 10 codes par quart d'heure et par personne, toutes demandes confondues. */
  private async limitCodes(user: UserDocument) {
    const r = await this.throttle.hit(`otp:${String(user._id)}`, 10, LOCK_MINUTES);
    if (!r.allowed) throw tooMany(`Trop de codes essayés. Réessayez dans ${r.retryInMinutes} min.`, 'locked');
  }

  // ---------- Application d'authentification ----------

  private get secret() {
    return this.config.getOrThrow<string>('jwtSecret');
  }

  /** Accepte un code de l'application ou un code de secours, une seule fois chacun. */
  private async useTotp(user: UserDocument, input: string): Promise<boolean> {
    if (/^\d{6}$/.test(input)) {
      const plain = unseal(this.secret, user.totpSecret);
      const step = plain ? matchTotp(plain, input) : null;
      return step !== null && this.users.patch(user._id, { totpLastStep: step }, { totpLastStep: { $lt: step } });
    }
    const hash = sha256(input.toUpperCase());
    const left = user.recoveryHashes.filter((h) => !safeEqual(h, hash));
    if (left.length === user.recoveryHashes.length) return false;
    return this.users.patch(user._id, { recoveryHashes: left }, { recoveryHashes: hash as any });
  }

  async setupTotp(user: UserDocument, password: string) {
    await this.confirmPassword(user, password);
    if (user.totpEnabledAt) throw new ConflictException('L’application d’authentification est déjà activée.');
    const secret = newSecret();
    await this.users.patch(user._id, { totpSecret: seal(this.secret, secret), totpLastStep: 0 });
    const url = otpauthUrl(secret, user.email);
    return { secret, otpauthUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 240 }) };
  }

  async enableTotp(user: UserDocument, code: string, sid: string) {
    if (user.totpEnabledAt) throw new ConflictException('L’application d’authentification est déjà activée.');
    await this.limitCodes(user);
    const plain = user.totpSecret ? unseal(this.secret, user.totpSecret) : null;
    const step = plain ? matchTotp(plain, code) : null;
    if (step === null) throw badCode();
    await this.throttle.clear(`otp:${String(user._id)}`);
    const recovery = recoveryCodes();
    await this.users.patch(user._id, { totpEnabledAt: new Date(), totpLastStep: step, recoveryHashes: recovery.map(sha256) });
    await this.sessions.closeAll(user._id, sid);
    this.mail.post(user.email, templates.changed(user.language, 'totp_on'));
    return { recoveryCodes: recovery };
  }

  async disableTotp(user: UserDocument, password: string) {
    await this.confirmPassword(user, password);
    await this.clearTotp(user);
  }

  private async clearTotp(user: UserDocument) {
    await this.users.patch(user._id, { totpEnabledAt: null, totpSecret: '', totpLastStep: 0, recoveryHashes: [] });
    this.mail.post(user.email, templates.changed(user.language, 'totp_off'));
  }

  // ---------- Inscription ----------

  async register(dto: RegisterDto, client: ClientInfo) {
    this.mail.assertReady();
    await this.limitIp(client.ip);
    const { signupEnabled, allowedEmailDomains } = await this.settings.get();
    if (!signupEnabled) throw denied('signup_off', 'Les demandes de compte sont fermées. Contactez un administrateur.');
    const domain = dto.email.split('@').pop()!;
    if (allowedEmailDomains.length && !allowedEmailDomains.includes(domain)) {
      throw new BadRequestException({ statusCode: 400, code: 'domain', message: `Utilisez votre adresse professionnelle (${allowedEmailDomains.map((d) => `@${d}`).join(', ')}).` });
    }
    if (!this.mail.canDeliver(dto.email)) throw new BadRequestException('Cette adresse ne peut pas recevoir d’e-mail.');
    const hash = await UsersService.hash(dto.password);
    const existing = await this.users.findByEmail(dto.email);
    const free = !existing || existing.status === AccountStatus.Rejected;
    const { doc, code } = await this.codes.create('signup', dto.email, {
      decoy: !free,
      // Rien n'est créé avant la vérification de l'adresse : la demande attend ici.
      data: free ? { fullName: dto.fullName, passwordHash: hash, role: dto.role ?? Role.Inspector, note: dto.note ?? '', language: dto.language ?? 'fr' } : {},
    });
    // Même réponse dans les deux cas : on ne dit pas à un inconnu si l'adresse a un compte.
    await this.mail.send(dto.email, free ? templates.code(dto.language, 'signup', code, CODE_MINUTES) : templates.exists(existing!.language));
    return { challengeId: String(doc._id), emailHint: maskEmail(dto.email), expiresIn: CODE_MINUTES * 60 };
  }

  async verifyRegister(challengeId: string, code: string) {
    const doc = await this.codes.check(challengeId, 'signup', code);
    const d = doc.data as { fullName: string; passwordHash: string; role: Role; note: string; language: string };
    const previous = await this.users.findByEmail(doc.email);
    if (previous?.status === AccountStatus.Rejected) await this.users.remove(previous);
    const user = await this.users.add({
      email: doc.email, fullName: d.fullName, passwordHash: d.passwordHash, role: d.role, language: d.language,
      requestNote: d.note, status: AccountStatus.Pending, isActive: false, emailVerifiedAt: new Date(),
    });
    // Le responsable HSE peut valider aussi, sauf une demande de son propre rôle.
    await this.notifications.notifyRoles(user.role === Role.HseManager ? [Role.Admin] : [Role.Admin, Role.HseManager], {
      kind: NotificationKind.AccountRequested, title: 'Demande de compte', body: `${user.fullName} · ${user.email}`, targetId: user._id,
    });
    const admins = (await this.users.list(Role.Admin)).filter(isUsable).map((a) => a.email);
    for (const to of this.mail.reachable(admins)) {
      this.mail.post(to, templates.request(user.fullName, user.email, user.requestNote, this.web('/users')));
    }
    return { status: AccountStatus.Pending };
  }

  /** Renvoie un code pour une demande en cours. */
  async resend(challengeId: string, client: ClientInfo) {
    await this.limitIp(client.ip);
    const { doc, code } = await this.codes.renew(challengeId, ['signup', 'login', 'reset', 'email']);
    if (doc.data?.method === 'totp') throw badCode();
    if (doc.codeHash) {
      const user = doc.userId ? await this.users.findById(String(doc.userId)) : null;
      const mail = templates.code(user?.language ?? doc.data?.language, doc.kind as any, code, CODE_MINUTES);
      // « Mot de passe oublié » : ne rien laisser deviner, même par la durée de la réponse.
      if (doc.kind === 'reset') this.mail.post(doc.email, mail);
      else await this.mail.send(doc.email, mail);
    }
    return { expiresIn: CODE_MINUTES * 60 };
  }

  // ---------- Mot de passe oublié et invitation ----------

  async forgot(email: string, client: ClientInfo) {
    this.mail.assertReady();
    await this.limitIp(client.ip);
    const user = await this.users.findByEmail(email);
    const real = !!user && isUsable(user);
    const { doc, code } = await this.codes.create('reset', email, { userId: real ? user!._id : null, decoy: !real });
    if (real) this.mail.post(email, templates.code(user!.language, 'reset', code, CODE_MINUTES));
    return { challengeId: String(doc._id), emailHint: maskEmail(email), expiresIn: CODE_MINUTES * 60 };
  }

  async reset(dto: ResetDto) {
    const doc = await this.codes.check(dto.challengeId, 'reset', dto.code);
    const user = doc.userId ? await this.users.findById(String(doc.userId)) : null;
    if (!user || !isUsable(user)) throw badCode();
    await this.users.setPassword(user, dto.password);
    if (!user.emailVerifiedAt) await this.users.patch(user._id, { emailVerifiedAt: new Date() });
    await this.afterPasswordChange(user);
  }

  private async afterPasswordChange(user: UserDocument, keepSid?: string) {
    await this.sessions.closeAll(user._id, keepSid);
    await this.codes.cancel({ userId: user._id });
    await this.throttle.clear(ThrottleService.loginKey(user.email));
    this.mail.post(user.email, templates.changed(user.language, 'password'));
  }

  async acceptInvite(dto: AcceptInviteDto, client: ClientInfo) {
    await this.limitIp(client.ip);
    const doc = await this.codes.checkInvite(dto.email, dto.code);
    const user = doc.userId ? await this.users.findById(String(doc.userId)) : null;
    if (!user || user.status !== AccountStatus.Invited) throw badCode();
    await this.users.patch(user._id, {
      passwordHash: await UsersService.hash(dto.password), status: AccountStatus.Active, isActive: true,
      // Le code n'a prouvé l'adresse que s'il est vraiment parti par e-mail.
      emailVerifiedAt: doc.data?.mailed ? new Date() : null,
    });
    return { email: user.email, role: user.role };
  }

  // ---------- Mon compte ----------

  /** Redemande le mot de passe avant une action sensible, avec la même limite que la connexion. */
  private async confirmPassword(user: UserDocument, password: string) {
    const key = `confirm:${String(user._id)}`;
    const r = await this.throttle.hit(key, MAX_LOGIN_TRIES, LOCK_MINUTES);
    if (!r.allowed) throw tooMany(`Trop d’essais. Réessayez dans ${r.retryInMinutes} min.`, 'locked');
    if (!(await UsersService.verify(password, user.passwordHash))) throw new BadRequestException('Mot de passe actuel incorrect');
    await this.throttle.clear(key);
  }

  async changePassword(user: UserDocument, current: string, next: string, sid: string) {
    await this.confirmPassword(user, current);
    if (current === next) throw new BadRequestException('Choisissez un mot de passe différent de l’actuel.');
    await this.users.setPassword(user, next);
    await this.afterPasswordChange(user, sid);
  }

  async updateMe(user: UserDocument, dto: UpdateMeDto) {
    await this.users.patch(user._id, { ...(dto.fullName ? { fullName: dto.fullName } : {}), ...(dto.language ? { language: dto.language } : {}) });
    return toUserResponse(await this.users.get(String(user._id)));
  }

  async changeEmail(user: UserDocument, email: string, password: string) {
    this.mail.assertReady();
    await this.confirmPassword(user, password);
    if (email === user.email) throw new BadRequestException('C’est déjà votre adresse.');
    if (!this.mail.canDeliver(email)) throw new BadRequestException('Cette adresse ne peut pas recevoir d’e-mail.');
    if (await this.users.findByEmail(email)) throw new ConflictException('Cet email existe déjà');
    const { doc, code } = await this.codes.create('email', email, { userId: user._id });
    await this.mail.send(email, templates.code(user.language, 'email', code, CODE_MINUTES));
    return { challengeId: String(doc._id), emailHint: maskEmail(email), expiresIn: CODE_MINUTES * 60 };
  }

  async verifyEmail(user: UserDocument, challengeId: string, code: string) {
    const doc = await this.codes.check(challengeId, 'email', code);
    if (String(doc.userId) !== String(user._id)) throw badCode();
    if (await this.users.findByEmail(doc.email)) throw new ConflictException('Cet email existe déjà');
    const old = user.email;
    await this.users.patch(user._id, { email: doc.email, emailVerifiedAt: new Date() });
    this.mail.post(old, templates.changed(user.language, 'email'));
    return toUserResponse(await this.users.get(String(user._id)));
  }

  async closeSession(userId: string, sid: string) {
    if (!(await this.sessions.close(userId, sid))) throw new NotFoundException('Connexion introuvable');
  }

  /** L'administrateur aide quelqu'un qui a perdu son téléphone. */
  async adminResetTotp(user: UserDocument) {
    if (!user.totpEnabledAt) throw new BadRequestException('Cette personne n’utilise pas d’application d’authentification.');
    await this.clearTotp(user);
    await this.sessions.closeAll(user._id);
  }
}
