import { Body, Controller, Get, Param, ParseEnumPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthUser, CurrentUser, Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { CreateUserDto } from './dto/user.dto';
import { MailService } from '../mail/mail.service';
import { SettingsService } from '../settings/settings.service';
import { ThrottleService } from '../security/throttle.service';
import { ProfilePhotosService } from './profile-photos.service';
import { MANAGERS, UserRightsService } from './user-rights.service';
import { isUsable, toAdminResponse, userSiteIds } from './user.schema';
import { UsersService } from './users.service';

@ApiTags('users')
@ApiBearerAuth()
@Roles(Role.Admin)
@Controller('users')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly throttle: ThrottleService,
    private readonly photos: ProfilePhotosService,
    private readonly rights: UserRightsService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
  ) {}

  /** Les comptes que la personne connectée gère, avec ce qu'elle peut faire sur chacun. */
  @Roles(...MANAGERS)
  @ApiQuery({ name: 'role', enum: Role, required: false })
  @Get()
  async list(@CurrentUser() me: AuthUser, @Query('role', new ParseEnumPipe(Role, { optional: true })) role?: Role) {
    const [users, locked] = await Promise.all([this.users.list(role), this.throttle.lockedEmails()]);
    return users.filter((u) => this.rights.sees(me, u)).map((u) => ({ ...toAdminResponse(u, locked.get(u.email) ?? null), can: this.rights.of(me, u) }));
  }

  /** Rôles et sites que la personne connectée peut donner (`sites` null = tous), et si un e-mail peut partir. */
  @Roles(...MANAGERS)
  @Get('rights')
  async mine(@CurrentUser() me: AuthUser) {
    return { roles: this.rights.roles(me), sites: this.rights.sites(me), maxSitesPerUser: (await this.settings.get()).maxSitesPerUser, mail: this.mail.mode };
  }

  /** Personnes à qui confier une action corrective (superviseur, responsable HSE). */
  @Roles(Role.Supervisor, Role.HseManager, Role.Admin)
  @Get('assignees')
  async assignees() {
    const roles = [Role.Inspector, Role.Supervisor, Role.HseManager];
    return (await this.users.list())
      .filter((u) => isUsable(u) && roles.includes(u.role))
      .map((u) => ({ id: String(u._id), fullName: u.fullName, role: u.role, siteIds: userSiteIds(u) }));
  }

  /** Photo de profil. `v` change avec la photo : l'adresse peut alors être gardée pour de bon. */
  @Roles(...Object.values(Role))
  @Get(':id/photo')
  async photo(@Param('id') id: string, @Query('v') v: string | undefined, @Res({ passthrough: true }) res: Response) {
    const p = await this.photos.open(id);
    res.set({
      'Content-Type': p.mimeType, 'Content-Length': String(p.size), 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': v === p.version ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    });
    return new StreamableFile(p.stream);
  }

  @Post()
  async create(@Body() dto: CreateUserDto) {
    return toAdminResponse(await this.users.create(dto));
  }
}
