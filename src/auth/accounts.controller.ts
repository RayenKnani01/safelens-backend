import { Body, Controller, Delete, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { UpdateUserDto } from '../users/dto/user.dto';
import { UsersService } from '../users/users.service';
import { AccountsService } from './accounts.service';
import { AuthService } from './auth.service';
import { ApproveDto, InviteDto, RejectDto } from './dto/auth.dto';

/** Demandes, invitations et dépannage des comptes (administrateur). */
@ApiTags('users')
@ApiBearerAuth()
@Roles(Role.Admin)
@Controller('users')
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly auth: AuthService,
    private readonly users: UsersService,
  ) {}

  @Patch(':id')
  update(@CurrentUser() admin: AuthUser, @Param('id') id: string, @Body() dto: UpdateUserDto) {
    return this.accounts.update(admin.id, id, dto);
  }

  /** Photo déplacée ou pas la bonne personne : les initiales reviennent. */
  @Delete(':id/photo')
  removePhoto(@Param('id') id: string) {
    return this.accounts.removePhoto(id);
  }

  @Post('invite')
  invite(@Body() dto: InviteDto) {
    return this.accounts.invite(dto);
  }

  /** Nouveau code d'invitation ; l'ancien ne marche plus. */
  @Post(':id/invite') @HttpCode(200)
  reinvite(@Param('id') id: string) {
    return this.accounts.reinvite(id);
  }

  @Post(':id/approve') @HttpCode(200)
  approve(@Param('id') id: string, @Body() dto: ApproveDto) {
    return this.accounts.approve(id, dto);
  }

  @Post(':id/reject') @HttpCode(200)
  reject(@Param('id') id: string, @Body() dto: RejectDto) {
    return this.accounts.reject(id, dto.reason ?? '');
  }

  @Post(':id/unlock') @HttpCode(200)
  unlock(@Param('id') id: string) {
    return this.accounts.unlock(id);
  }

  /** Déconnecte la personne de tous ses appareils. */
  @Post(':id/logout') @HttpCode(204)
  logout(@Param('id') id: string) {
    return this.accounts.logout(id);
  }

  /** Téléphone perdu : retire l'application d'authentification. */
  @Post(':id/reset-totp') @HttpCode(204)
  async resetTotp(@Param('id') id: string) {
    await this.auth.adminResetTotp(await this.users.get(id));
  }
}
