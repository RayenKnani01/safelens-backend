import { Body, Controller, Delete, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { UpdateUserDto } from '../users/dto/user.dto';
import { MANAGERS, UserRightsService } from '../users/user-rights.service';
import { UsersService } from '../users/users.service';
import { AccountsService } from './accounts.service';
import { AuthService } from './auth.service';
import { ApproveDto, InviteDto, RejectDto } from './dto/auth.dto';

/** Demandes, invitations et dépannage des comptes : l'administrateur partout, les autres sur les comptes qu'ils gèrent. */
@ApiTags('users')
@ApiBearerAuth()
@Roles(...MANAGERS)
@Controller('users')
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly auth: AuthService,
    private readonly users: UsersService,
    private readonly rights: UserRightsService,
  ) {}

  /** Après la décision, l'écran sait encore ce que la personne peut faire. */
  private async view<T extends { id: string }>(me: AuthUser, r: T | Promise<T>) {
    const u = await r;
    return { ...u, can: this.rights.of(me, await this.users.get(u.id)) };
  }

  private async invited(me: AuthUser, r: ReturnType<AccountsService['invite']>) {
    const i = await r;
    return { ...i, user: await this.view(me, i.user) };
  }

  @Patch(':id')
  async update(@CurrentUser() me: AuthUser, @Param('id') id: string, @Body() dto: UpdateUserDto) {
    await this.rights.checkUpdate(me, id, dto);
    return this.view(me, this.accounts.update(me.id, id, dto));
  }

  /** Photo déplacée ou pas la bonne personne : les initiales reviennent. */
  @Delete(':id/photo')
  async removePhoto(@CurrentUser() me: AuthUser, @Param('id') id: string) {
    await this.rights.target(me, id);
    return this.view(me, this.accounts.removePhoto(id));
  }

  @Post('invite')
  invite(@CurrentUser() me: AuthUser, @Body() dto: InviteDto) {
    this.rights.checkGrant(me, dto.role, dto.siteIds);
    return this.invited(me, this.accounts.invite(dto));
  }

  /** Nouveau code d'invitation ; l'ancien ne marche plus. */
  @Post(':id/invite') @HttpCode(200)
  async reinvite(@CurrentUser() me: AuthUser, @Param('id') id: string) {
    await this.rights.target(me, id);
    return this.invited(me, this.accounts.reinvite(id));
  }

  @Post(':id/approve') @HttpCode(200)
  async approve(@CurrentUser() me: AuthUser, @Param('id') id: string, @Body() dto: ApproveDto) {
    await this.rights.target(me, id);
    this.rights.checkGrant(me, dto.role, dto.siteIds);
    return this.view(me, this.accounts.approve(id, dto));
  }

  @Post(':id/reject') @HttpCode(200)
  async reject(@CurrentUser() me: AuthUser, @Param('id') id: string, @Body() dto: RejectDto) {
    await this.rights.target(me, id);
    return this.view(me, this.accounts.reject(id, dto.reason ?? ''));
  }

  @Post(':id/unlock') @HttpCode(200)
  async unlock(@CurrentUser() me: AuthUser, @Param('id') id: string) {
    await this.rights.target(me, id);
    return this.view(me, this.accounts.unlock(id));
  }

  /** Déconnecte la personne de tous ses appareils. */
  @Post(':id/logout') @HttpCode(204)
  async logout(@CurrentUser() me: AuthUser, @Param('id') id: string) {
    await this.rights.target(me, id);
    return this.accounts.logout(id);
  }

  /** Téléphone perdu : retire l'application d'authentification. */
  @Roles(Role.Admin)
  @Post(':id/reset-totp') @HttpCode(204)
  async resetTotp(@Param('id') id: string) {
    await this.auth.adminResetTotp(await this.users.get(id));
  }
}
