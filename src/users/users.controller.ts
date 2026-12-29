import { Body, Controller, Get, Param, ParseEnumPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { CreateUserDto } from './dto/user.dto';
import { ThrottleService } from '../security/throttle.service';
import { ProfilePhotosService } from './profile-photos.service';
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
  ) {}

  @ApiQuery({ name: 'role', enum: Role, required: false })
  @Get()
  async list(@Query('role', new ParseEnumPipe(Role, { optional: true })) role?: Role) {
    const [users, locked] = await Promise.all([this.users.list(role), this.throttle.lockedEmails()]);
    return users.map((u) => toAdminResponse(u, locked.get(u.email) ?? null));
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
