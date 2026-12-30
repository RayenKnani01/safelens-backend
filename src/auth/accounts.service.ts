import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../mail/mail.service';
import { templates } from '../mail/mail.templates';
import { ThrottleService } from '../security/throttle.service';
import { AccountStatus, toAdminResponse, UserDocument } from '../users/user.schema';
import { UpdateUserDto } from '../users/dto/user.dto';
import { ProfilePhotosService } from '../users/profile-photos.service';
import { UsersService } from '../users/users.service';
import { CodesService, INVITE_DAYS } from './codes.service';
import { randomToken } from './crypto';
import { ApproveDto, InviteDto } from './dto/auth.dto';
import { SessionsService } from './sessions.service';

/** Décisions de l'administrateur sur les comptes. */
@Injectable()
export class AccountsService {
  constructor(
    private readonly users: UsersService,
    private readonly codes: CodesService,
    private readonly sessions: SessionsService,
    private readonly throttle: ThrottleService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
    private readonly photos: ProfilePhotosService,
  ) {}

  private web(path = '') {
    return `${this.config.get<string>('webUrl', 'http://localhost:5173')}${path}`;
  }

  async approve(id: string, dto: ApproveDto) {
    const user = await this.users.get(id);
    if (![AccountStatus.Pending, AccountStatus.Rejected].includes(user.status)) throw new BadRequestException('Cette demande a déjà été traitée.');
    const siteIds = await this.users.checkSites(dto.siteIds ?? []);
    await this.users.patch(user._id, { status: AccountStatus.Active, isActive: true, role: dto.role, siteIds, siteId: siteIds[0] ?? null });
    this.mail.post(user.email, templates.approved(user.language, user.fullName, this.web()));
    return toAdminResponse(await this.users.get(id));
  }

  async reject(id: string, reason: string) {
    const user = await this.users.get(id);
    if (user.status !== AccountStatus.Pending) throw new BadRequestException('Cette demande a déjà été traitée.');
    await this.users.patch(user._id, { status: AccountStatus.Rejected, isActive: false });
    this.mail.post(user.email, templates.rejected(user.language, user.fullName, reason));
    return toAdminResponse(await this.users.get(id));
  }

  async invite(dto: InviteDto) {
    const user = await this.users.add({
      fullName: dto.fullName, email: dto.email, role: dto.role, siteIds: dto.siteIds, language: dto.language,
      // Mot de passe impossible à deviner : la personne choisit le sien avec le code.
      passwordHash: await UsersService.hash(randomToken()), status: AccountStatus.Invited, isActive: false,
    });
    return this.sendInvite(user);
  }

  async reinvite(id: string) {
    const user = await this.users.get(id);
    if (user.status !== AccountStatus.Invited) throw new BadRequestException('Cette personne a déjà activé son compte.');
    return this.sendInvite(user);
  }

  /** Sans e-mail possible, le code revient à l'administrateur, qui le transmet lui-même. */
  private async sendInvite(user: UserDocument) {
    await this.codes.cancel({ email: user.email, kind: 'invite' });
    const mailed = this.mail.canDeliver(user.email);
    const { code } = await this.codes.create('invite', user.email, { userId: user._id, minutes: INVITE_DAYS * 24 * 60, data: { mailed } });
    let sent = mailed;
    if (mailed) {
      try {
        await this.mail.send(user.email, templates.invitation(user.language, user.fullName, code, this.web(`/invitation#${encodeURIComponent(user.email)}`), INVITE_DAYS));
      } catch {
        sent = false;
      }
    }
    return { user: toAdminResponse(await this.users.get(String(user._id))), sent, code: mailed ? null : code };
  }

  /** Nom, adresse, rôle, sites, activation. */
  async update(adminId: string, id: string, dto: UpdateUserDto) {
    const { email: old, status } = await this.users.get(id);
    if (id === adminId && dto.email && dto.email.trim().toLowerCase() !== old) {
      throw new BadRequestException('Changez votre propre adresse dans « Mon compte » : un code y vérifie la nouvelle.');
    }
    const user = await this.users.update(id, dto);
    if (user.email !== old && status === AccountStatus.Active) {
      // Un code déjà parti vers l'ancienne adresse ne doit plus rien ouvrir.
      await this.codes.cancel({ userId: user._id });
      await this.codes.cancel({ email: old });
      await this.throttle.clear(ThrottleService.loginKey(old));
      this.mail.post(old, templates.changed(user.language, 'email'));
      this.mail.post(user.email, templates.newLogin(user.language, user.fullName, user.email, this.web()));
    }
    return toAdminResponse(user);
  }

  /** Ferme tous les accès d'un compte puis le supprime. Le travail en cours se transmet avant : voir DeparturesService. */
  async remove(user: UserDocument) {
    const email = user.email;
    await this.photos.replace(user, ''); // son nom reste dans les rapports, pas son visage
    await this.users.remove(user);
    await this.sessions.closeAll(user._id);
    await this.codes.cancel({ userId: user._id });
    await this.codes.cancel({ email });
    await this.throttle.clear(ThrottleService.loginKey(email));
    await this.throttle.clear(`otp:${String(user._id)}`);
  }

  async removePhoto(id: string) {
    return toAdminResponse(await this.photos.remove(await this.users.get(id)));
  }

  async unlock(id: string) {
    const user = await this.users.get(id);
    await this.throttle.clear(ThrottleService.loginKey(user.email));
    await this.throttle.clear(`otp:${String(user._id)}`);
    return toAdminResponse(user);
  }

  async logout(id: string) {
    await this.sessions.closeAll((await this.users.get(id))._id);
  }
}
